import "server-only";

import { createHash } from "node:crypto";

import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";

import {
  applicationDrafts,
  candidateLinks,
  db,
  jobs,
  organization,
  type ApplicationDraft,
} from "@harly/db";

import { verifyResumeUpload } from "@/features/applications/resume-upload";
import { emailBinding } from "@/features/candidate-links/service";
import { createLogger } from "@/lib/logger";
import { storage } from "@/lib/storage";
import { isWorkspaceStorageKey } from "@/lib/storage-validation";

import { parseDraftContent, type DraftContent } from "./content";

const log = createLogger("application-drafts");

export const DRAFT_TTL_MS = 14 * 86_400_000;
/** Saved copies kept per address and job: a save from another device never replaces one. */
export const DRAFT_COPIES = 5;

export const DRAFT_LINK_PURPOSE = "resume_draft" as const;

export type StoredDraft = { content: DraftContent; openedAt?: string };

type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

const normalize = (email: string) => email.trim().toLowerCase();

/**
 * `email_hash` fills the unique index per saved copy, not per address: whoever
 * types an address they do not own must not be able to overwrite what its owner
 * saved. Every lookup by address uses `email`.
 */
const slot = (email: string, draftId: string) =>
  createHash("sha256").update(`${emailBinding(email)}:${draftId}`).digest("hex");

const ofAddress = (workspaceId: string, jobId: string, email: string) =>
  and(
    eq(applicationDrafts.workspaceId, workspaceId),
    eq(applicationDrafts.jobId, jobId),
    eq(applicationDrafts.email, normalize(email)),
  );

export const draftContentOf = (row: ApplicationDraft) =>
  parseDraftContent((row.data as StoredDraft).content);

/** The row, unless it expired (the job that deletes it may not have run). */
export async function findDraft(
  workspaceId: string,
  draftId: string | undefined,
  executor: Executor = db,
): Promise<ApplicationDraft | null> {
  if (!draftId || !/^[0-9a-f-]{36}$/i.test(draftId)) return null;
  const query = executor
    .select()
    .from(applicationDrafts)
    .where(and(eq(applicationDrafts.workspaceId, workspaceId), eq(applicationDrafts.id, draftId)))
    .limit(1);
  const [row] = executor === db ? await query : await query.for("update");
  return row && row.expiresAt > new Date() ? row : null;
}

/**
 * Deletes files that only deleted drafts pointed at. A file an application, a
 * profile or another draft uses stays.
 */
export async function releaseDraftFiles(keys: (string | null)[]): Promise<number> {
  if (!keys.some(Boolean)) return 0;
  // Loaded when needed: the email registry imports this module, and the sweep
  // opens its logger as soon as it is imported.
  const { findReferencedUploadTokens, uploadTokenFromKey } = await import(
    "@/features/candidates/orphan-uploads"
  );
  const candidates = keys.flatMap((key) => {
    const token = key ? uploadTokenFromKey(key) : null;
    return key && token ? [{ key, token }] : [];
  });
  if (candidates.length === 0) return 0;
  let deleted = 0;
  try {
    const used = await findReferencedUploadTokens([...new Set(candidates.map((item) => item.token))]);
    for (const { key, token } of candidates) {
      if (used.has(token)) continue;
      await storage.delete(key);
      deleted += 1;
    }
  } catch (error) {
    // The workspace's orphan upload sweep finds what stays behind.
    log.warn({ err: error }, "could not delete the file of an application draft");
  }
  return deleted;
}

async function removeDrafts(where: ReturnType<typeof and>) {
  const rows = await db
    .delete(applicationDrafts)
    .where(where)
    .returning({ id: applicationDrafts.id, key: applicationDrafts.resumeKey });
  if (rows.length === 0) return { drafts: 0, files: 0 };
  const ids = rows.map((row) => row.id);
  await db
    .delete(candidateLinks)
    .where(
      and(
        eq(candidateLinks.purpose, DRAFT_LINK_PURPOSE),
        inArray(sql`${candidateLinks.data}->>'draftId'`, ids),
      ),
    );
  return { drafts: rows.length, files: await releaseDraftFiles(rows.map((row) => row.key)) };
}

export const deleteDraft = (workspaceId: string, draftId: string) =>
  removeDrafts(and(eq(applicationDrafts.workspaceId, workspaceId), eq(applicationDrafts.id, draftId)));

/** Once an application exists for the address, its drafts have no purpose left. */
export const deleteDraftsOfAddress = (workspaceId: string, jobId: string, email: string) =>
  removeDrafts(ofAddress(workspaceId, jobId, email));

export async function purgeExpiredDrafts(now = new Date()) {
  return removeDrafts(and(lte(applicationDrafts.expiresAt, now)));
}

/** The upload as storage has it, or nothing: a draft never records an unchecked key. */
async function checkedResume(workspaceId: string, resume: DraftContent["resume"]) {
  if (!resume || !isWorkspaceStorageKey(workspaceId, resume.key, "resumes")) return undefined;
  const verified = await verifyResumeUpload({
    workspaceId,
    key: resume.key,
    fileName: resume.fileName,
    fileType: resume.fileType,
    fileSize: resume.fileSize,
  });
  return verified ? { ...resume, ...verified } : undefined;
}

/** Writes the copy `draftId`, creating it if it is not there. */
export async function storeDraft(input: {
  workspaceId: string;
  jobId: string;
  draftId: string;
  email: string;
  content: DraftContent;
  locale: string | null;
  /** False: only overwrite an existing copy. */
  create: boolean;
}): Promise<boolean> {
  const { workspaceId, jobId, draftId } = input;
  const email = normalize(input.email);
  const resume = await checkedResume(workspaceId, input.content.resume);
  const content = { ...input.content, resume, fields: { ...input.content.fields, email } };
  const values = {
    data: { content } satisfies StoredDraft as Record<string, unknown>,
    resumeKey: resume?.key ?? null,
    locale: input.locale,
    expiresAt: new Date(Date.now() + DRAFT_TTL_MS),
  };
  const released: (string | null)[] = [];
  const stored = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`application-draft:${jobId}:${emailBinding(email)}`}, 0))`,
    );
    const rows = await tx
      .select({
        id: applicationDrafts.id,
        key: applicationDrafts.resumeKey,
        data: applicationDrafts.data,
      })
      .from(applicationDrafts)
      .where(ofAddress(workspaceId, jobId, email))
      .orderBy(asc(applicationDrafts.updatedAt), asc(applicationDrafts.id));
    const own = rows.find((row) => row.id === draftId);
    if (own) {
      await tx
        .update(applicationDrafts)
        .set({ ...values, updatedAt: new Date() })
        .where(eq(applicationDrafts.id, draftId));
      if (own.key !== values.resumeKey) released.push(own.key);
      return true;
    }
    if (!input.create) return false;
    // Copies their owner opened go last.
    const spare = [...rows].sort(
      (a, b) => Number(Boolean((a.data as StoredDraft).openedAt)) - Number(Boolean((b.data as StoredDraft).openedAt)),
    );
    const extra = spare.slice(0, Math.max(0, rows.length - DRAFT_COPIES + 1));
    if (extra.length > 0) {
      await tx.delete(applicationDrafts).where(inArray(applicationDrafts.id, extra.map((row) => row.id)));
      released.push(...extra.map((row) => row.key));
    }
    await tx
      .insert(applicationDrafts)
      .values({ id: draftId, workspaceId, jobId, email, emailHash: slot(email, draftId), ...values });
    return true;
  });
  await releaseDraftFiles(released);
  return stored;
}

/** The job of a draft, with what a page about it says and whether it still takes applications. */
export async function draftJob(workspaceId: string, jobId: string, executor: Executor = db) {
  const [row] = await executor
    .select({
      title: jobs.title,
      slug: jobs.slug,
      status: jobs.status,
      publishedAt: jobs.publishedAt,
      validThrough: jobs.validThrough,
      deletedAt: jobs.deletedAt,
      workspaceName: organization.name,
      workspaceSlug: organization.slug,
    })
    .from(jobs)
    .innerJoin(organization, eq(organization.id, jobs.workspaceId))
    .where(and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspaceId)))
    .limit(1);
  return row ?? null;
}
