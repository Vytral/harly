"use server";

import { cookies, headers } from "next/headers";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getTranslations } from "@/i18n/server";
import { withDeliveryBudget } from "@/lib/email/delivery-budget";
import { processEmailOutbox } from "@/lib/email/outbox-processor";
import { createLogger } from "@/lib/logger";
import { PORTAL_SESSION_COOKIE, resolvePortalSession } from "@/lib/portal-auth";
import { clientIp, enforcePersistentRateLimit } from "@/server/api/ratelimit";

import { availabilitySchema, saveAvailability } from "./availability";
import { cancelEmailChange, confirmEmailChange, requestEmailChange } from "./email-change";
import { requestHumanReview } from "./human-review";
import { parseReplacedResume, replaceOwnResume } from "./resume";
import { withdrawOwnApplication } from "./withdraw";
import { WITHDRAW_REASONS } from "./withdraw-reasons";

const log = createLogger("portal-self-service");

export type SelfServiceResult = { ok: true } | { ok: false; error: string };

async function portalSession() {
  const token = (await cookies()).get(PORTAL_SESSION_COOKIE)?.value;
  const session = token ? await resolvePortalSession(token) : null;
  return session ? { ...session, token: token! } : null;
}

async function requestIp() {
  const incoming = await headers();
  return clientIp(
    new Request("http://harly.local", {
      headers: {
        "x-forwarded-for": incoming.get("x-forwarded-for") ?? "",
        "x-real-ip": incoming.get("x-real-ip") ?? "",
      },
    }),
  );
}

/** Runs a signed-in action, answering failures in the candidate's language. */
async function signedIn(
  run: (session: NonNullable<Awaited<ReturnType<typeof portalSession>>>) => Promise<{ reason: string } | null>,
): Promise<SelfServiceResult> {
  const t = await getTranslations("server.portal.selfService");
  try {
    const session = await portalSession();
    if (!session) return { ok: false, error: t("sessionExpired") };
    const refused = await run(session);
    return refused ? { ok: false, error: t(refused.reason) } : { ok: true };
  } catch (error) {
    log.error({ error }, "portal self-service action failed");
    return { ok: false, error: t("failed") };
  }
}

function sendLater(workspaceId: string, ids: string[]) {
  if (ids.length === 0) return;
  // After the response, so that how long the provider takes tells nothing.
  after(() =>
    withDeliveryBudget(processEmailOutbox({ ids, workspaceId })).catch((error) =>
      log.error({ error }, "email change mail will be retried by the worker"),
    ),
  );
}

const withdrawSchema = z.object({
  applicationId: z.uuid(),
  reasonCode: z.enum(WITHDRAW_REASONS).nullable(),
  note: z.string().max(5000),
});

export async function withdrawApplicationAction(
  input: z.input<typeof withdrawSchema>,
): Promise<SelfServiceResult> {
  return signedIn(async (session) => {
    const parsed = withdrawSchema.safeParse(input);
    if (!parsed.success) return { reason: "invalid" };
    const result = await withdrawOwnApplication(session, parsed.data);
    if (!result.ok) return { reason: `withdraw_${result.reason}` };
    revalidatePath("/portal", "layout");
    revalidatePath(`/dashboard/candidates/${session.candidateId}`);
    return null;
  });
}

const resumeSchema = z.object({
  key: z.string().min(1).max(600),
  fileName: z.string().trim().min(1).max(255),
  fileType: z.string().max(150),
  fileSize: z.number().int().positive(),
});

export async function replaceResumeAction(input: z.input<typeof resumeSchema>): Promise<SelfServiceResult> {
  return signedIn(async (session) => {
    const parsed = resumeSchema.safeParse(input);
    if (!parsed.success) return { reason: "resume_invalid" };
    const result = await replaceOwnResume(session, parsed.data);
    if (!result.ok) return { reason: `resume_${result.reason}` };
    after(() => parseReplacedResume(session));
    revalidatePath("/portal/profile");
    revalidatePath(`/dashboard/candidates/${session.candidateId}`);
    return null;
  });
}

export async function saveAvailabilityAction(input: {
  earliestStartDate: string;
  noticePeriod: string;
  interviewAvailability: string;
}): Promise<SelfServiceResult> {
  return signedIn(async (session) => {
    const parsed = availabilitySchema.safeParse(input);
    if (!parsed.success) return { reason: "invalid" };
    if (!(await saveAvailability(session, parsed.data))) return { reason: "failed" };
    revalidatePath("/portal/profile");
    revalidatePath(`/dashboard/candidates/${session.candidateId}`);
    return null;
  });
}

export async function requestEmailChangeAction(input: {
  email: string;
  password: string;
}): Promise<SelfServiceResult> {
  return signedIn(async (session) => {
    const parsed = z.object({ email: z.string().max(320), password: z.string().max(200) }).safeParse(input);
    if (!parsed.success) return { reason: "email_invalid" };
    const result = await requestEmailChange(session, {
      ...parsed.data,
      sessionToken: session.token,
      ip: await requestIp(),
    });
    if (!result.ok) return { reason: `email_${result.reason}` };
    sendLater(session.workspaceId, result.outboxIds);
    revalidatePath("/portal/profile");
    return null;
  });
}

export async function cancelEmailChangeAction(): Promise<SelfServiceResult> {
  return signedIn(async (session) => {
    await cancelEmailChange(session);
    revalidatePath("/portal/profile");
    return null;
  });
}

/** No session: the link, sent to the new address, is the proof. */
export async function confirmEmailChangeAction(token: string): Promise<SelfServiceResult> {
  const t = await getTranslations("server.portal.selfService");
  try {
    await enforcePersistentRateLimit(`portal-email-confirm:${await requestIp()}`, {
      limit: 30,
      windowMs: 60_000,
    });
    const result = await confirmEmailChange(String(token));
    if (!result.ok) return { ok: false, error: t(`confirm_${result.reason}`) };
    // Every session is gone, this browser's too.
    const store = await cookies();
    if (store.get(PORTAL_SESSION_COOKIE)) store.delete(PORTAL_SESSION_COOKIE);
    sendLater(result.workspaceId, [result.outboxId]);
    return { ok: true };
  } catch (error) {
    log.error({ error }, "confirmEmailChangeAction failed");
    return { ok: false, error: t("failed") };
  }
}

const reviewSchema = z.object({ applicationId: z.uuid(), message: z.string().max(2000) });

export async function requestHumanReviewAction(input: z.input<typeof reviewSchema>): Promise<SelfServiceResult> {
  return signedIn(async (session) => {
    const parsed = reviewSchema.safeParse(input);
    if (!parsed.success) return { reason: "invalid" };
    const result = await requestHumanReview(
      { workspaceId: session.workspaceId, candidateId: session.candidateId },
      parsed.data.applicationId,
      parsed.data.message,
    );
    return result.ok ? null : { reason: result.reason === "rateLimited" ? "reviewRateLimited" : "reviewUnavailable" };
  });
}
