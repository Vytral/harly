import "server-only";

import { and, asc, eq, inArray, isNull } from "drizzle-orm";

import { ApiError } from "@harly/api";
import {
  activityEvents,
  applications,
  candidates,
  db,
  jobs,
  user,
} from "@harly/db";

import type { BulkItemResult, BulkResult } from "@/components/ui/bulk-result";
import { bulkResult } from "@/components/ui/bulk-result";
import { candidateHref, DIRECTORY_ORIGIN } from "@/features/candidates/origin";
import { mailboxKey } from "@/features/comms/decide";
import { notify } from "@/features/comms/notify";
import { FEEDBACK_DUE_AFTER_HOURS } from "@/features/interviews/feedback-requests";
import {
  jobsAccessibleToMember,
  listMembersWithJobAccess,
  loadJobAccessTargets,
  type EligibleMember,
} from "@/features/jobs/member-access";
import {
  MAX_FEEDBACK_NOTE_LENGTH,
  MAX_FEEDBACK_REVIEWERS,
  upsertFeedbackRequest,
} from "@/features/review/feedback-requests";
import { reviewSessionHref } from "@/features/review-session/shared";
import {
  actorHasPermission,
  jobScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";
import { getTranslations } from "@/i18n/server";
import { logAuditEvent } from "@/lib/audit-log";
import { persistDomainEvent, publishPersistedDomainEvents, type PersistedDomainEvent } from "@/server/events/emit";

import { MAX_BULK_FEEDBACK } from "./shared";

/**
 * "Ask for feedback" on many applications at once: a result for each one, and
 * each reviewer is told once about everything they were asked in that go. The
 * requests are the same rows as those made one at a time from a profile.
 */

export type BulkFeedbackInput = {
  applicationIds: readonly string[];
  reviewerIds: readonly string[];
  note?: string | null;
  dueAt?: Date | null;
  /** One per submission of the form, so a repeat notifies nobody twice. */
  requestKey: string;
};

function assertMayAsk(actor: WorkspaceSearchActor) {
  if (
    !actorHasPermission(actor, "candidates:view") ||
    !actorHasPermission(actor, "collab:write")
  ) {
    throw ApiError.forbidden("You do not have permission to ask for feedback.");
  }
}

function checkedIds(applicationIds: readonly string[]): string[] {
  const ids = [...new Set(applicationIds)];
  if (ids.length === 0) throw ApiError.unprocessable("Choose at least one application.");
  if (ids.length > MAX_BULK_FEEDBACK) {
    throw ApiError.unprocessable(`Ask about at most ${MAX_BULK_FEEDBACK} applications at a time.`);
  }
  return ids;
}

/** The applications the actor can see, with what a request needs of each. */
async function loadApplications(actor: WorkspaceSearchActor, ids: string[]) {
  return db
    .select({
      id: applications.id,
      candidateId: applications.candidateId,
      jobId: applications.jobId,
      status: applications.status,
      jobTitle: jobs.title,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      email: candidates.email,
      anonymizedAt: candidates.anonymizedAt,
    })
    .from(applications)
    .innerJoin(
      candidates,
      and(eq(candidates.id, applications.candidateId), isNull(candidates.deletedAt)),
    )
    .innerJoin(jobs, and(eq(jobs.id, applications.jobId), isNull(jobs.deletedAt)))
    .where(
      and(
        eq(applications.workspaceId, actor.workspaceId),
        inArray(applications.id, ids),
        jobScopeSql(actor),
      ),
    );
}

/** Who may answer about each job: they see it and may give feedback. */
async function reviewersByJob(workspaceId: string, jobIds: string[]) {
  const targets = await loadJobAccessTargets(workspaceId, jobIds);
  return new Map<string, EligibleMember[]>(
    await Promise.all(
      targets.map(
        async (job) =>
          [
            job.id,
            await listMembersWithJobAccess({ workspaceId, job, permission: "interviews:feedback" }),
          ] as const,
      ),
    ),
  );
}

async function writableJobs(actor: WorkspaceSearchActor, jobIds: string[]) {
  return jobsAccessibleToMember({
    workspaceId: actor.workspaceId,
    userId: actor.userId,
    permission: "collab:write",
    targets: await loadJobAccessTargets(actor.workspaceId, jobIds),
  });
}

/** Everyone who can answer about at least one of the chosen applications. */
export async function listBulkFeedbackReviewers(
  actor: WorkspaceSearchActor,
  applicationIds: readonly string[],
): Promise<{ userId: string; name: string }[]> {
  assertMayAsk(actor);
  const rows = await loadApplications(actor, checkedIds(applicationIds));
  const jobIds = [...new Set(rows.map((row) => row.jobId))];
  const writable = await writableJobs(actor, jobIds);
  const byJob = await reviewersByJob(actor.workspaceId, jobIds.filter((id) => writable.has(id)));
  const people = new Map(
    [...byJob.values()]
      .flat()
      .filter((entry) => entry.userId !== actor.userId)
      .map((entry) => [entry.userId, entry.name]),
  );
  return [...people]
    .map(([userId, name]) => ({ userId, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function requestFeedbackBulk(
  actor: WorkspaceSearchActor,
  input: BulkFeedbackInput,
): Promise<BulkResult> {
  assertMayAsk(actor);
  const ids = checkedIds(input.applicationIds);
  const reviewerIds = [...new Set(input.reviewerIds)];
  if (reviewerIds.length === 0) throw ApiError.unprocessable("Choose at least one teammate.");
  if (reviewerIds.length > MAX_FEEDBACK_REVIEWERS) {
    throw ApiError.unprocessable(`Ask at most ${MAX_FEEDBACK_REVIEWERS} people at a time.`);
  }
  if (reviewerIds.includes(actor.userId)) {
    throw ApiError.unprocessable("You cannot request feedback from yourself.");
  }
  const note = input.note?.trim() || null;
  if (note && note.length > MAX_FEEDBACK_NOTE_LENGTH) {
    throw ApiError.unprocessable("The note is too long.");
  }
  const now = new Date();
  const dueAt = input.dueAt ?? new Date(now.getTime() + FEEDBACK_DUE_AFTER_HOURS * 3_600_000);
  if (Number.isNaN(dueAt.getTime()) || dueAt.getTime() <= now.getTime()) {
    throw ApiError.unprocessable("The due date must be in the future.");
  }

  const rows = await loadApplications(actor, ids);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const jobIds = [...new Set(rows.map((row) => row.jobId))];
  const writable = await writableJobs(actor, jobIds);
  const eligible = await reviewersByJob(actor.workspaceId, jobIds);
  // Only members of this workspace are ever named, whatever ids were sent.
  const known = new Map(
    [...eligible.values()].flat().map((entry) => [entry.userId, entry]),
  );
  if (reviewerIds.some((id) => !known.has(id))) {
    throw ApiError.unprocessable(
      "Everyone you ask needs access to one of these jobs and permission to give feedback.",
    );
  }

  const t = await getTranslations("features.feedback.bulk.reason");
  const items = new Map<string, BulkItemResult>();
  const asked: { row: (typeof rows)[number]; reviewers: string[] }[] = [];

  for (const id of ids) {
    const row = byId.get(id);
    // Outside the actor's sight: never named.
    if (!row || !writable.has(row.jobId)) {
      items.set(id, { id, label: "", status: "skipped", reason: t("notFound") });
      continue;
    }
    const item: BulkItemResult = {
      id,
      label: `${row.firstName} ${row.lastName}`.trim(),
      status: "done",
      href: candidateHref(row.candidateId, DIRECTORY_ORIGIN, id) as BulkItemResult["href"],
    };
    items.set(id, item);
    if (row.anonymizedAt) {
      Object.assign(item, { status: "skipped", label: "", href: undefined, reason: t("notFound") });
      continue;
    }
    const email = mailboxKey(row.email);
    const reviewers = reviewerIds.filter((reviewerId) =>
      (eligible.get(row.jobId) ?? []).some(
        // Nobody is asked about their own application.
        (entry) => entry.userId === reviewerId && mailboxKey(entry.email) !== email,
      ),
    );
    if (reviewers.length === 0) {
      Object.assign(item, { status: "skipped", reason: t("nobody") });
      continue;
    }
    const left = reviewerIds.filter((reviewerId) => !reviewers.includes(reviewerId));
    if (left.length > 0) {
      item.reason = t("partly", { names: left.map((reviewerId) => known.get(reviewerId)!.name).join(", ") });
    }
    asked.push({ row, reviewers });
  }

  const [sender] = await db
    .select({ name: user.name })
    .from(user)
    .where(eq(user.id, actor.userId))
    .limit(1);
  const actorName = sender?.name ?? "A teammate";

  const events: PersistedDomainEvent[] = [];
  const written = await db.transaction(async (tx) => {
    if (asked.length === 0) return [];
    // Locked in one order, so a decision cannot close one between check and ask.
    const active = new Set(
      (
        await tx
          .select({ id: applications.id, status: applications.status })
          .from(applications)
          .where(
            and(
              eq(applications.workspaceId, actor.workspaceId),
              inArray(applications.id, asked.map((entry) => entry.row.id)),
            ),
          )
          .orderBy(asc(applications.id))
          .for("update")
      ).flatMap((row) => (row.status === "active" ? [row.id] : [])),
    );
    const open = asked
      .filter(({ row }) => {
        if (active.has(row.id)) return true;
        Object.assign(items.get(row.id)!, { status: "skipped", reason: t("closed") });
        return false;
      })
      .sort((a, b) => a.row.id.localeCompare(b.row.id));

    const perReviewer = new Map<string, typeof open>();
    for (const entry of open) {
      const { row, reviewers } = entry;
      for (const reviewerId of reviewers) {
        await upsertFeedbackRequest(tx, {
          workspaceId: actor.workspaceId,
          applicationId: row.id,
          userId: reviewerId,
          requestedById: actor.userId,
          note,
          dueAt,
          now,
        });
        perReviewer.set(reviewerId, [...(perReviewer.get(reviewerId) ?? []), entry]);
      }
      await tx.insert(activityEvents).values({
        workspaceId: actor.workspaceId,
        actorId: actor.userId,
        entityType: "application",
        entityId: row.id,
        type: "feedback.requested",
        metadata: {
          applicationId: row.id,
          jobId: row.jobId,
          reviewerIds: reviewers,
          reviewerNames: reviewers.map((id) => known.get(id)!.name),
          dueAt: dueAt.toISOString(),
        },
      });
      events.push(
        await persistDomainEvent(tx, {
          name: "feedback.requested",
          workspaceId: actor.workspaceId,
          actorId: actor.userId,
          aggregateType: "application",
          aggregateId: row.id,
          payload: {
            application: { id: row.id },
            candidate: { id: row.candidateId },
            reviewerIds: reviewers,
            dueAt: dueAt.toISOString(),
          },
        }),
      );
    }

    for (const [reviewerId, about] of perReviewer) {
      const only = about.length === 1 ? about[0]!.row : null;
      const applicationIds = about.map((entry) => entry.row.id);
      // No ratings, no names beyond a lone candidate's, and no note: it may
      // mention people the notice is not about.
      await notify(
        {
          workspaceId: actor.workspaceId,
          actorUserId: actor.userId,
          surface: "dashboard",
          event: {
            kind: "team",
            type: "feedback.due",
            recipients: [reviewerId],
            ...(only ? { applicationId: only.id } : {}),
          },
          notificationType: only ? "feedback.requested" : "feedback.requested_many",
          href: reviewSessionHref({ kind: "ids", applicationIds }),
          metadata: only ? { applicationId: only.id } : { applicationIds },
          copy: only
            ? {
                key: "feedbackRequested",
                values: {
                  actor: actorName,
                  candidateName: `${only.firstName} ${only.lastName}`.trim(),
                  job: only.jobTitle,
                },
              }
            : {
                key: "feedbackRequestedMany",
                values: { actor: actorName, count: about.length },
              },
          dedupeKey: `feedback-bulk:${input.requestKey}:${reviewerId}`,
        },
        tx,
      );
    }
    return open;
  });
  await publishPersistedDomainEvents(events);

  for (const { row, reviewers } of written) {
    await logAuditEvent({
      workspaceId: actor.workspaceId,
      actorId: actor.userId,
      action: "application.feedback_requested",
      resourceType: "application",
      resourceId: row.id,
      metadata: { reviewerIds: reviewers, dueAt: dueAt.toISOString() },
    });
  }

  return bulkResult([...items.values()], ids.length);
}
