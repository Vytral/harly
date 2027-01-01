import "server-only";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import {
  applications,
  candidateTags,
  candidates,
  db,
  effectiveStageKind,
  interviews,
  isTerminalStageKind,
  jobStages,
  jobs,
  offers,
  organization,
  poolEntries,
} from "@harly/db";

import { referencedVariables } from "@/features/candidates/bulk-email";
import { jobsAccessibleToMember, loadJobAccessTargets } from "@/features/jobs/member-access";
import { consentEndedAmong, consentEndedWithoutActive } from "@/features/pool/consent";
import { pendingRejectionNotices } from "@/features/portal/rejection-visibility";
import { isSampleEmailAddress } from "@/features/sample-data/constants";
import { candidateScopeSql, jobScopeSql, type WorkspaceSearchActor } from "@/features/search/scope";
import { findBlockedAddresses } from "@/lib/email/suppression";

import { APPLICATION_ACTIONS, type BulkParams, type BulkReason } from "./types";

/**
 * Who a background action would act on, and why not the others. The preview,
 * the start and every slice of the run ask here, so they cannot disagree.
 */

export type Target = {
  candidateId: string;
  applicationId: string | null;
  /** Empty for a record the actor cannot see or that was erased: never named. */
  name: string;
  email: string;
  reason: BulkReason | null;
  jobId: string | null;
  jobTitle: string | null;
  stageId: string | null;
  status: string | null;
  ownerId: string | null;
  changedAt: Date | null;
  sentOffer: boolean;
};

export type TargetRef = { candidateId: string | null; applicationId: string | null };

const CHUNK = 1000;

function chunks<T>(values: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < values.length; at += CHUNK) out.push(values.slice(at, at + CHUNK));
  return out;
}

const hidden = (ref: TargetRef, reason: BulkReason): Target => ({
  candidateId: ref.candidateId ?? "",
  applicationId: ref.applicationId,
  name: "",
  email: "",
  reason,
  jobId: null,
  jobTitle: null,
  stageId: null,
  status: null,
  ownerId: null,
  changedAt: null,
  sentOffer: false,
});

type PersonColumns = {
  firstName: string;
  lastName: string;
  email: string;
  anonymizedAt: Date | null;
};

const person = (row: PersonColumns) =>
  row.anonymizedAt
    ? { name: "", email: "" }
    : { name: `${row.firstName} ${row.lastName}`.trim(), email: row.email };

const personColumns = {
  firstName: candidates.firstName,
  lastName: candidates.lastName,
  email: candidates.email,
  anonymizedAt: candidates.anonymizedAt,
};

export async function applicationTargets(
  actor: WorkspaceSearchActor,
  refs: readonly TargetRef[],
): Promise<Target[]> {
  const found = new Map<string, Target>();
  for (const part of chunks(refs.flatMap((ref) => ref.applicationId ?? []))) {
    const rows = await db
      .select({
        ...personColumns,
        applicationId: applications.id,
        candidateId: applications.candidateId,
        jobId: applications.jobId,
        jobTitle: jobs.title,
        stageId: applications.currentStageId,
        status: applications.status,
        ownerId: applications.ownerId,
        changedAt: applications.updatedAt,
      })
      .from(applications)
      .innerJoin(
        candidates,
        and(
          eq(candidates.id, applications.candidateId),
          eq(candidates.workspaceId, actor.workspaceId),
          isNull(candidates.deletedAt),
        ),
      )
      .innerJoin(
        jobs,
        and(eq(jobs.id, applications.jobId), eq(jobs.workspaceId, actor.workspaceId), isNull(jobs.deletedAt)),
      )
      .where(
        and(
          eq(applications.workspaceId, actor.workspaceId),
          inArray(applications.id, part),
          jobScopeSql(actor),
        ),
      );
    for (const { firstName, lastName, email, anonymizedAt, ...row } of rows) {
      found.set(row.applicationId, {
        ...row,
        ...person({ firstName, lastName, email, anonymizedAt }),
        reason: anonymizedAt ? "anonymized" : null,
        sentOffer: false,
      });
    }
  }
  return refs.map((ref) => found.get(ref.applicationId ?? "") ?? hidden(ref, "notFound"));
}

async function candidateTargets(
  actor: WorkspaceSearchActor,
  refs: readonly TargetRef[],
): Promise<Target[]> {
  const found = new Map<string, Target>();
  for (const part of chunks(refs.flatMap((ref) => ref.candidateId ?? []))) {
    const rows = await db
      .select({ ...personColumns, id: candidates.id })
      .from(candidates)
      .where(
        and(
          eq(candidates.workspaceId, actor.workspaceId),
          inArray(candidates.id, part),
          isNull(candidates.deletedAt),
          candidateScopeSql(actor, candidates.id),
        ),
      );
    for (const row of rows) {
      found.set(row.id, {
        ...hidden({ candidateId: row.id, applicationId: null }, "notFound"),
        ...person(row),
        reason: row.anonymizedAt ? "anonymized" : null,
      });
    }
  }
  return refs.map((ref) => found.get(ref.candidateId ?? "") ?? hidden(ref, "notFound"));
}

/** The stage a bulk move goes into: live, open, on a job the actor may see. */
export async function moveDestination(actor: WorkspaceSearchActor, stageId: string) {
  const [row] = await db
    .select({ stage: jobStages })
    .from(jobStages)
    .innerJoin(
      jobs,
      and(eq(jobs.id, jobStages.jobId), eq(jobs.workspaceId, actor.workspaceId), isNull(jobs.deletedAt)),
    )
    .where(
      and(
        eq(jobStages.workspaceId, actor.workspaceId),
        eq(jobStages.id, stageId),
        isNull(jobStages.archivedAt),
        jobScopeSql(actor),
      ),
    )
    .limit(1);
  const stage = row?.stage;
  return stage && !isTerminalStageKind(effectiveStageKind(stage)) ? stage : null;
}

const set = (target: Target, reason: BulkReason) => {
  target.reason ??= reason;
};

async function checkReject(
  workspaceId: string,
  params: Extract<BulkParams, { action: "reject" }>,
  targets: Target[],
) {
  for (const target of targets) {
    if (target.status === "rejected") set(target, "alreadyRejected");
    else if (target.status !== "active") set(target, "closed");
  }
  const open = targets.filter((target) => !target.reason);
  const sent = new Map<string, boolean>();
  for (const part of chunks(open.map((target) => target.applicationId!))) {
    const rows = await db
      .select({ applicationId: offers.applicationId, submissionId: offers.esignSubmissionId })
      .from(offers)
      .where(
        and(eq(offers.workspaceId, workspaceId), inArray(offers.applicationId, part), eq(offers.status, "sent")),
      );
    for (const row of rows) {
      // A request at an outside signing provider is revoked while the offer is
      // closed; a run does not wait on it, so that one is rejected by hand.
      const outside = Boolean(row.submissionId && !row.submissionId.startsWith("native:"));
      sent.set(row.applicationId!, outside || Boolean(sent.get(row.applicationId!)));
    }
  }
  for (const target of open) {
    const outside = sent.get(target.applicationId!);
    if (outside === undefined) continue;
    target.sentOffer = true;
    if (!params.includeSentOffers) set(target, "sentOffer");
    else if (outside) set(target, "signingOffer");
    else if (params.sendEmail && params.emailDelayHours) set(target, "sentOfferDelay");
  }
  // One rejection email a person: their other applications are rejected by hand.
  if (params.sendEmail) {
    const seen = new Set<string>();
    for (const target of targets) {
      if (target.reason) continue;
      if (seen.has(target.candidateId)) set(target, "sameCandidate");
      seen.add(target.candidateId);
    }
  }
}

async function checkOwner(
  actor: WorkspaceSearchActor,
  ownerId: string | null,
  targets: Target[],
) {
  for (const target of targets) if (target.ownerId === ownerId) set(target, "alreadyOwner");
  if (!ownerId) return;
  const open = targets.filter((target) => !target.reason);
  const jobTargets = await loadJobAccessTargets(actor.workspaceId, open.map((target) => target.jobId!));
  const theirs = await jobsAccessibleToMember({
    workspaceId: actor.workspaceId,
    userId: ownerId,
    permission: "candidates:view",
    targets: jobTargets,
  });
  for (const target of open) if (!theirs.has(target.jobId!)) set(target, "ownerNoAccess");
}

async function checkAlready(
  workspaceId: string,
  params: Extract<BulkParams, { action: "tag" | "pool" | "poolRemove" }>,
  targets: Target[],
) {
  const held = new Set<string>();
  for (const part of chunks(targets.filter((target) => !target.reason).map((t) => t.candidateId))) {
    const rows =
      params.action === "tag"
        ? await db
            .select({ candidateId: candidateTags.candidateId })
            .from(candidateTags)
            .where(
              and(
                eq(candidateTags.workspaceId, workspaceId),
                inArray(candidateTags.candidateId, part),
                eq(candidateTags.label, params.label),
              ),
            )
        : await db
            .select({ candidateId: poolEntries.candidateId })
            .from(poolEntries)
            .where(
              and(
                eq(poolEntries.workspaceId, workspaceId),
                inArray(poolEntries.candidateId, part),
                isNull(poolEntries.removedAt),
              ),
            );
    for (const row of rows) held.add(row.candidateId);
  }
  if (params.action === "poolRemove") {
    for (const target of targets) if (!held.has(target.candidateId)) set(target, "notInPool");
    return;
  }
  const reason = params.action === "tag" ? "alreadyTagged" : "alreadyInPool";
  for (const target of targets) if (held.has(target.candidateId)) set(target, reason);
}

/** Variables of a bulk email that need an application to have a value. */
const NEEDS_APPLICATION = "job_title";

async function checkEmail(
  workspaceId: string,
  params: Extract<BulkParams, { action: "email" }>,
  targets: Target[],
) {
  const open = targets.filter((target) => !target.reason);
  const blocked = await findBlockedAddresses(workspaceId, open.map((target) => target.email), "bulk");
  const theirs: { id: string; candidateId: string; status: string }[] = [];
  for (const part of chunks(open.map((target) => target.candidateId))) {
    theirs.push(
      ...(await db
        .select({ id: applications.id, candidateId: applications.candidateId, status: applications.status })
        .from(applications)
        .innerJoin(jobs, and(eq(jobs.id, applications.jobId), isNull(jobs.deletedAt)))
        .where(and(eq(applications.workspaceId, workspaceId), inArray(applications.candidateId, part)))),
    );
  }
  const pending = await pendingRejectionNotices(workspaceId, theirs.map((row) => row.id));
  const notReady = new Set(theirs.flatMap((row) => (pending.has(row.id) ? [row.candidateId] : [])));
  const applied = new Set(theirs.map((row) => row.candidateId));
  const ended = new Set<string>();
  for (const part of chunks(open.map((target) => target.candidateId))) {
    // Mail from the talent pool is about future roles, whatever else is open.
    const without = params.talentPool
      ? await consentEndedAmong(workspaceId, part)
      : await consentEndedWithoutActive(workspaceId, part, theirs);
    for (const id of without) ended.add(id);
  }
  const needsJob = referencedVariables(`${params.subject}\n${params.body}`).includes(NEEDS_APPLICATION);
  for (const target of open) {
    if (ended.has(target.candidateId)) set(target, "consentEnded");
    // One reason for all of these, so none of them can be told apart.
    else if (
      notReady.has(target.candidateId) ||
      isSampleEmailAddress(target.email) ||
      blocked.has(target.email.trim().toLowerCase())
    ) {
      set(target, "cannotEmail");
    } else if (needsJob && !applied.has(target.candidateId)) {
      set(target, "missingValue");
    }
  }
}

/** Every target with the reason it is left out, or null when the action applies. */
export async function classify(
  actor: WorkspaceSearchActor,
  params: BulkParams,
  refs: readonly TargetRef[],
): Promise<Target[]> {
  if (!APPLICATION_ACTIONS.has(params.action)) {
    const targets = await candidateTargets(actor, refs);
    if (params.action === "email") await checkEmail(actor.workspaceId, params, targets);
    else if (params.action === "tag" || params.action === "pool" || params.action === "poolRemove") {
      await checkAlready(actor.workspaceId, params, targets);
    }
    return targets;
  }
  const targets = await applicationTargets(actor, refs);
  if (params.action === "reject") await checkReject(actor.workspaceId, params, targets);
  else if (params.action === "owner") await checkOwner(actor, params.ownerId, targets);
  else if (params.action === "move") {
    const stage = await moveDestination(actor, params.toStageId);
    for (const target of targets) {
      if (!stage) set(target, "invalidStage");
      else if (target.jobId !== stage.jobId) set(target, "otherJob");
      else if (target.status !== "active") set(target, "closed");
      else if (target.stageId === stage.id) set(target, "alreadyThere");
    }
  }
  return targets;
}

/** Upcoming interviews that rejecting these applications cancels. */
export async function upcomingInterviews(workspaceId: string, applicationIds: readonly string[]) {
  let total = 0;
  for (const part of chunks(applicationIds)) {
    const [row] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(interviews)
      .where(
        and(
          eq(interviews.workspaceId, workspaceId),
          inArray(interviews.applicationId, part),
          eq(interviews.status, "scheduled"),
          sql`${interviews.scheduledAt} > now()`,
        ),
      );
    total += row?.value ?? 0;
  }
  return total;
}

export async function workspaceName(workspaceId: string) {
  const [row] = await db
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    .limit(1);
  return row?.name ?? "";
}
