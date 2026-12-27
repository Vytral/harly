import "server-only";

import { and, desc, eq, isNull, sql } from "drizzle-orm";

import { activityEvents, applications, candidateFiles, candidates, db, jobs } from "@harly/db";

import { scheduleApplicationResumeParse } from "@/features/applications/auto-resume-parse";
import { verifyResumeUpload } from "@/features/applications/resume-upload";
import { createLogger } from "@/lib/logger";
import { enforcePersistentRateLimit } from "@/server/api/ratelimit";
import { persistDomainEvent, publishPersistedDomainEvents } from "@/server/events/emit";

import type { PortalPrincipal } from "./messages";
import { asCandidateSees } from "./rejection-visibility";

const log = createLogger("portal-resume");

/** The applications the candidate sees as open. A held rejection still counts. */
async function openApplications({ workspaceId, candidateId }: PortalPrincipal) {
  const rows = await db
    .select({
      id: applications.id,
      status: applications.status,
      currentStageId: applications.currentStageId,
      updatedAt: applications.updatedAt,
      ownerId: applications.ownerId,
      jobId: applications.jobId,
      jobTitle: jobs.title,
    })
    .from(applications)
    .innerJoin(jobs, and(eq(jobs.id, applications.jobId), isNull(jobs.deletedAt)))
    .where(and(eq(applications.workspaceId, workspaceId), eq(applications.candidateId, candidateId)));
  return (await asCandidateSees(workspaceId, rows)).filter((row) => row.status === "active");
}

export type OwnResume = {
  /** Their own latest upload; never a file the team added. */
  current: { fileName: string; uploadedAt: Date } | null;
  canReplace: boolean;
};

export async function readOwnResume(principal: PortalPrincipal): Promise<OwnResume> {
  const [current] = await db
    .select({ fileName: candidateFiles.fileName, uploadedAt: candidateFiles.createdAt })
    .from(candidateFiles)
    .where(
      and(
        eq(candidateFiles.workspaceId, principal.workspaceId),
        eq(candidateFiles.candidateId, principal.candidateId),
        isNull(candidateFiles.uploadedById),
      ),
    )
    .orderBy(desc(candidateFiles.createdAt))
    .limit(1);
  return { current: current ?? null, canReplace: (await openApplications(principal)).length > 0 };
}

export type ReplaceResumeResult =
  | { ok: true }
  | { ok: false; reason: "unavailable" | "invalid" | "rate_limited" };

/**
 * Add a newer resume to the candidate's files, where the team reads the latest
 * one. Earlier files stay, and nothing already evaluated is run again.
 */
export async function replaceOwnResume(
  principal: PortalPrincipal,
  upload: { key: string; fileName: string; fileType?: string; fileSize?: number },
): Promise<ReplaceResumeResult> {
  const { workspaceId, candidateId } = principal;
  const open = await openApplications(principal);
  if (open.length === 0) return { ok: false, reason: "unavailable" };
  const verified = await verifyResumeUpload({ workspaceId, ...upload });
  if (!verified) return { ok: false, reason: "invalid" };

  // Asked before the transaction, which would otherwise hold a connection while
  // the limiter takes another. A resubmission of a stored upload costs nothing.
  const [before] = await db
    .select({ id: candidateFiles.id })
    .from(candidateFiles)
    .where(and(eq(candidateFiles.workspaceId, workspaceId), eq(candidateFiles.fileUrl, verified.fileUrl)))
    .limit(1);
  if (!before) {
    try {
      await enforcePersistentRateLimit(`portal-resume:${candidateId}`, {
        limit: 5,
        windowMs: 24 * 60 * 60_000,
      });
    } catch {
      return { ok: false, reason: "rate_limited" };
    }
  }

  const stored = await db.transaction(async (tx) => {
    // One upload is stored once, however often it is submitted.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`portal-resume:${verified.key}`}))`);
    const [used] = await tx
      .select({ candidateId: candidateFiles.candidateId })
      .from(candidateFiles)
      .where(and(eq(candidateFiles.workspaceId, workspaceId), eq(candidateFiles.fileUrl, verified.fileUrl)))
      .limit(1);
    if (used) return used.candidateId === candidateId ? "again" : "invalid";
    const [candidate] = await tx
      .select({ id: candidates.id })
      .from(candidates)
      .where(
        and(
          eq(candidates.id, candidateId),
          eq(candidates.workspaceId, workspaceId),
          isNull(candidates.deletedAt),
          isNull(candidates.anonymizedAt),
        ),
      )
      .for("update");
    if (!candidate) return "unavailable";
    const [file] = await tx
      .insert(candidateFiles)
      .values({
        workspaceId,
        candidateId,
        fileName: verified.fileName,
        fileUrl: verified.fileUrl,
        fileType: verified.fileType,
        fileSize: verified.fileSize,
      })
      .returning({ id: candidateFiles.id });
    await tx.insert(activityEvents).values({
      workspaceId,
      actorId: null,
      entityType: "candidate",
      entityId: candidateId,
      type: "file.uploaded",
      metadata: { fileName: verified.fileName, via: "candidate" },
    });
    return persistDomainEvent(tx, {
      name: "candidate.resume_updated",
      workspaceId,
      aggregateType: "candidate",
      aggregateId: candidateId,
      payload: { candidateId, fileId: file!.id },
    });
  });
  if (stored === "again") return { ok: true };
  if (typeof stored === "string") return { ok: false, reason: stored };

  await publishPersistedDomainEvents([stored], db);
  await tellTheTeam(principal, open, stored.eventId).catch((error) =>
    log.error({ error }, "the team could not be told about a new resume"),
  );
  return { ok: true };
}

/** Parsed like any resume they sent. Call it after the response. */
export async function parseReplacedResume({ workspaceId, candidateId }: PortalPrincipal) {
  await scheduleApplicationResumeParse(candidateId, workspaceId);
}

/** The owner of each open application, else its hiring team. One notice each. */
async function tellTheTeam(
  { workspaceId, candidateId }: PortalPrincipal,
  open: Awaited<ReturnType<typeof openApplications>>,
  eventId: string,
) {
  const [candidate] = await db
    .select({ firstName: candidates.firstName, lastName: candidates.lastName })
    .from(candidates)
    .where(and(eq(candidates.id, candidateId), eq(candidates.workspaceId, workspaceId)));
  if (!candidate) return;
  const { notify } = await import("@/features/comms/notify");
  for (const application of open) {
    await notify({
      workspaceId,
      actorUserId: null,
      surface: "system",
      event: {
        kind: "team",
        type: "candidate.reply",
        applicationId: application.id,
        candidateId,
        jobId: application.jobId,
        ...(application.ownerId ? { recipients: [application.ownerId] } : {}),
      },
      notificationType: "candidate.resume_updated",
      dedupeKey: `resume:${eventId}`,
      href: `/dashboard/candidates/${candidateId}`,
      copy: {
        key: "candidateResumeUpdated",
        values: { name: `${candidate.firstName} ${candidate.lastName}`.trim() },
      },
      metadata: { candidateId, jobId: application.jobId },
    });
  }
}
