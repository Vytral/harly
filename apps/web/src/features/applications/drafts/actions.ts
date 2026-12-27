"use server";

import { randomUUID } from "node:crypto";
import { cookies, headers } from "next/headers";
import { after } from "next/server";
import { z } from "zod";

import { getPublicJobApplicationContext } from "@/features/applications/data";
import { getLocale } from "@/i18n/server";
import { verifyCaptchaToken } from "@/lib/captcha";
import { createLogger } from "@/lib/logger";
import { currentOriginHash, passesPortalRateLimit } from "@/lib/portal-rate-limit";
import { storage } from "@/lib/storage";
import { isWorkspaceStorageKey } from "@/lib/storage-validation";
import { clientIp } from "@/server/api/ratelimit";

import { parseDraftContent, type DraftContent } from "./content";
import { canEmailDraftLinks, mayEmailAddress, queueDraftEmail } from "./mail";
import { DRAFT_COOKIE, readDraftHandle, readOpenTicket, signDraftHandle } from "./proof";
import { deleteDraft, draftContentOf, findDraft, storeDraft } from "./server";

const log = createLogger("application-drafts");

type Job = { jobSlug: string; workspaceSlug?: string };

export type SaveDraftResult =
  | { ok: true; handle: string }
  | { ok: false; code: "closed" | "invalid" | "captcha" | "busy" | "unavailable" };

/**
 * Saves a copy and emails a link to it, only when the person asks. The answer
 * does not depend on the address: everything that does runs after the response.
 */
export async function saveDraftAction(
  input: Job & { content: unknown; handle?: string; captchaToken: string | null },
): Promise<SaveDraftResult> {
  const context = await getPublicJobApplicationContext(input);
  if (!context) return { ok: false, code: "closed" };
  const { workspaceId, id: jobId } = context;
  const content = parseDraftContent(input.content);
  const email = z.string().email().max(320).safeParse(content?.fields.email?.trim().toLowerCase());
  if (!content || !email.success || !content.fields.firstName?.trim()) {
    return { ok: false, code: "invalid" };
  }
  if (!(await passesPortalRateLimit(`draft-save:${await currentOriginHash()}`, [{ limit: 10, windowMs: 60 * 60_000 }]))) {
    return { ok: false, code: "busy" };
  }
  if (!(await canEmailDraftLinks(workspaceId))) return { ok: false, code: "unavailable" };
  const requestHeaders = await headers();
  const remoteIp = clientIp({
    headers: new Headers({
      "x-forwarded-for": requestHeaders.get("x-forwarded-for") ?? "",
      "x-real-ip": requestHeaders.get("x-real-ip") ?? "",
    }),
  } as Request);
  if (!(await verifyCaptchaToken(input.captchaToken, workspaceId, remoteIp, true))) {
    return { ok: false, code: "captcha" };
  }
  if (!(await passesPortalRateLimit(`draft-job:${workspaceId}:${jobId}`, [{ limit: 100, windowMs: 60 * 60_000 }]))) {
    return { ok: false, code: "busy" };
  }

  const proven = readDraftHandle(input.handle, jobId, email.data);
  const draftId = proven ?? randomUUID();
  const locale = await getLocale();
  after(async () => {
    try {
      const mail = await mayEmailAddress(workspaceId, email.data);
      const stored = await storeDraft({
        workspaceId,
        jobId,
        draftId,
        email: email.data,
        content,
        locale,
        // Past the address limit no new copy is made: there would be no link to it.
        create: mail,
      });
      if (stored && mail) await queueDraftEmail(workspaceId, draftId);
    } catch (error) {
      log.error({ error }, "application draft could not be saved");
    }
  });
  return { ok: true, handle: signDraftHandle(draftId, jobId, email.data) };
}

async function resumeExists(workspaceId: string, key: string): Promise<boolean> {
  if (!isWorkspaceStorageKey(workspaceId, key, "resumes")) return false;
  try {
    return (await storage.list(key.slice(0, key.lastIndexOf("/") + 1))).includes(key);
  } catch {
    return false;
  }
}

/** Whether the file a draft in this browser names can still be sent. */
export async function draftResumeExistsAction(input: Job & { key: string }): Promise<boolean> {
  const context = await getPublicJobApplicationContext(input);
  if (!context) return false;
  const allowed = await passesPortalRateLimit(`draft-resume:${await currentOriginHash()}`, [
    { limit: 60, windowMs: 60_000 },
  ]);
  return allowed && resumeExists(context.workspaceId, String(input.key));
}

export type OpenedDraft = { content: DraftContent; handle: string; savedAt: string };

/** The draft of the emailed link this browser has just spent. Works once. */
export async function openDraftAction(input: Job): Promise<OpenedDraft | null> {
  const context = await getPublicJobApplicationContext(input);
  if (!context) return null;
  const jar = await cookies();
  const draftId = readOpenTicket(jar.get(DRAFT_COOKIE)?.value, context.id);
  if (!draftId) return null;
  jar.delete(DRAFT_COOKIE);
  const draft = await findDraft(context.workspaceId, draftId);
  const content = draft && draft.jobId === context.id ? draftContentOf(draft) : null;
  if (!draft || !content) return null;
  if (content.resume && !(await resumeExists(context.workspaceId, content.resume.key))) {
    delete content.resume;
  }
  return {
    content,
    handle: signDraftHandle(draft.id, context.id, draft.email),
    savedAt: draft.updatedAt.toISOString(),
  };
}

/** Deletes the copy this browser saved. Says nothing about whether there was one. */
export async function discardDraftAction(input: Job & { handle: string; email: string }): Promise<void> {
  const context = await getPublicJobApplicationContext(input);
  if (!context) return;
  const draftId = readDraftHandle(input.handle, context.id, String(input.email));
  if (draftId) await deleteDraft(context.workspaceId, draftId);
}
