import "server-only";

import { and, desc, eq, isNull, sql } from "drizzle-orm";

import {
  db,
  jobApprovalRequests,
  jobHiringTeam,
  jobs,
  member,
  user,
  type Job,
  type JobApprovalRequest,
} from "@harly/db";

import { getWorkspaceContext } from "@/features/workspaces/context";
import {
  getRolePolicy,
  requireJobPermission,
  requirePermission,
} from "@/features/workspaces/permissions-server";
import { roleIsAllPowerful } from "@/features/workspaces/permissions";
import { jobVisibleUnderScope } from "@/features/search/scope";
import { logAuditEvent } from "@/lib/audit-log";
import { notify } from "@/features/comms/notify";
import { announce } from "@/server/events/product-events";

import {
  applyJobStatusChange,
  type JobLifecycleEffects,
  type JobStatusFailureCode,
} from "./lifecycle";
import { getPublishBlockers } from "./validation";

/**
 * Job approval: a recruiter asks one named person to sign off on a draft job,
 * and approving publishes it through the same lifecycle service as every other
 * publish (same blockers, same event, same audit entry).
 *
 * Functions return `{ ok, code }` instead of throwing, so the dashboard can show
 * a translated message even in production, where thrown messages are redacted.
 */

export type ApprovalFailureCode =
  | JobStatusFailureCode
  | "jobNotDraft"
  | "approverIsRequester"
  | "approverNotEligible"
  | "approvalNotFound"
  | "approvalAlreadyDecided"
  | "notAssignedApprover"
  | "approvalNotAllowed"
  | "commentRequired";

export type ApprovalResult<T> =
  | ({ ok: true } & T)
  | { ok: false; code: ApprovalFailureCode };

export type ApproverOption = { userId: string; name: string; email: string };

/** Members who can approve this job: active, holding `jobs:approve`, able to see it. */
export async function listEligibleApprovers(
  workspaceId: string,
  job: Pick<Job, "id" | "department" | "jobLocationRegion">,
  excludeUserId?: string,
): Promise<ApproverOption[]> {
  const [members, team] = await Promise.all([
    db
      .select({
        userId: member.userId,
        role: member.role,
        name: user.name,
        email: user.email,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, workspaceId), eq(member.status, "active")))
      .orderBy(user.name),
    db
      .select({ userId: jobHiringTeam.userId })
      .from(jobHiringTeam)
      .where(
        and(
          eq(jobHiringTeam.workspaceId, workspaceId),
          eq(jobHiringTeam.jobId, job.id),
        ),
      ),
  ]);
  const assigned = new Set(team.map((row) => row.userId));
  const policies = new Map<string, Awaited<ReturnType<typeof getRolePolicy>>>();

  const eligible: ApproverOption[] = [];
  for (const row of members) {
    if (row.userId === excludeUserId) continue;
    let policy = policies.get(row.role);
    if (!policy) {
      policy = await getRolePolicy(workspaceId, row.role);
      policies.set(row.role, policy);
    }
    if (!policy.permissions.includes("jobs:approve")) continue;
    if (
      !jobVisibleUnderScope(
        policy.scope,
        { department: job.department, region: job.jobLocationRegion },
        assigned.has(row.userId),
      )
    ) {
      continue;
    }
    eligible.push({ userId: row.userId, name: row.name, email: row.email });
  }
  return eligible;
}

async function loadLiveJob(workspaceId: string, jobId: string): Promise<Job | null> {
  const [job] = await db
    .select()
    .from(jobs)
    .where(
      and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspaceId), isNull(jobs.deletedAt)),
    )
    .limit(1);
  return job ?? null;
}

async function loadRequest(workspaceId: string, requestId: string) {
  const [request] = await db
    .select()
    .from(jobApprovalRequests)
    .where(
      and(
        eq(jobApprovalRequests.id, requestId),
        eq(jobApprovalRequests.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  return request ?? null;
}

async function oversightIds(workspaceId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: member.userId })
    .from(member)
    .where(
      and(
        eq(member.organizationId, workspaceId),
        sql`${member.role} in ('owner', 'admin')`,
      ),
    );
  return rows.map((row) => row.userId);
}

function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if ((current as { code?: string }).code === "23505") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** Ask `approverId` to approve a draft job. One pending request per job. */
export async function requestJobApproval(input: {
  jobId: string;
  approverId: string;
}): Promise<ApprovalResult<{ request: JobApprovalRequest; existing: boolean }>> {
  const ctx = await requireJobPermission("jobs:edit", input.jobId);
  const workspaceId = ctx.organization.id;
  const job = await loadLiveJob(workspaceId, input.jobId);
  if (!job) return { ok: false, code: "jobNotFound" };
  if (job.status !== "draft") return { ok: false, code: "jobNotDraft" };

  const [blocker] = getPublishBlockers({
    description: job.description,
    contentSections: job.contentSections,
    validThrough: job.validThrough,
  });
  if (blocker) return { ok: false, code: blocker };

  if (input.approverId === ctx.user.id) {
    return { ok: false, code: "approverIsRequester" };
  }
  const approvers = await listEligibleApprovers(workspaceId, job, ctx.user.id);
  if (!approvers.some((approver) => approver.userId === input.approverId)) {
    return { ok: false, code: "approverNotEligible" };
  }

  let request: JobApprovalRequest;
  try {
    const [created] = await db
      .insert(jobApprovalRequests)
      .values({
        workspaceId,
        jobId: job.id,
        requesterId: ctx.user.id,
        approverId: input.approverId,
      })
      .returning();
    request = created!;
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const existing = await getPendingJobApproval(job.id);
    if (!existing) throw error;
    return { ok: true, request: existing, existing: true };
  }

  const oversight = await oversightIds(workspaceId);
  await notify(
    {
      workspaceId: workspaceId,
      // The recipients are already without the actor where they should be.
      actorUserId: null,
      actorId: ctx.user.id,
      surface: "dashboard",
      event: { kind: "team", type: "approval", jobId: job.id, recipients: [input.approverId, ...oversight].filter((id) => id !== ctx.user.id) },
      notificationType: "job.approval_requested",
      title: `Approval requested: ${job.title}`,
      body: "Review this job before recruiting starts.",
      href: `/dashboard/jobs/${job.id}`,
      metadata: { jobId: job.id, requestId: request.id },
      copy: { key: "jobApprovalRequested", values: { jobTitle: job.title } },
      dedupeKey: `approval:${request.id}:requested`,
    },
  );
  await logAuditEvent({
    workspaceId,
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    action: "job.approval_requested",
    resourceType: "job",
    resourceId: job.id,
    severity: "info",
    metadata: { approverId: input.approverId, requestId: request.id },
  });
  return { ok: true, request, existing: false };
}

class ApprovalAbort extends Error {
  constructor(readonly code: ApprovalFailureCode) {
    super(code);
  }
}

/**
 * Approve or reject a pending request assigned to the caller. Approving
 * publishes the job in the same transaction (publish blockers apply); a refused
 * publish leaves the request pending. Rejecting needs a comment.
 */
export async function decideJobApproval(input: {
  requestId: string;
  decision: "approved" | "rejected";
  comment?: string;
}): Promise<ApprovalResult<{ request: JobApprovalRequest; jobTitle: string }>> {
  const ctx = await requirePermission("jobs:approve");
  const workspaceId = ctx.organization.id;
  const request = await loadRequest(workspaceId, input.requestId);
  if (!request) return { ok: false, code: "approvalNotFound" };
  await requireJobPermission("jobs:approve", request.jobId);
  if (request.approverId !== ctx.user.id) {
    return { ok: false, code: "notAssignedApprover" };
  }
  if (request.status !== "pending") {
    return { ok: false, code: "approvalAlreadyDecided" };
  }
  const comment = input.comment?.trim() || null;
  if (input.decision === "rejected" && !comment) {
    return { ok: false, code: "commentRequired" };
  }
  const job = await loadLiveJob(workspaceId, request.jobId);
  if (!job) return { ok: false, code: "jobNotFound" };

  const now = new Date();
  const published: { effects: JobLifecycleEffects | null } = { effects: null };
  let updated: JobApprovalRequest;
  try {
    updated = await db.transaction(async (tx) => {
      const [next] = await tx
        .update(jobApprovalRequests)
        .set({ status: input.decision, comment, decidedAt: now, updatedAt: now })
        .where(
          and(
            eq(jobApprovalRequests.id, request.id),
            eq(jobApprovalRequests.status, "pending"),
          ),
        )
        .returning();
      if (!next) throw new ApprovalAbort("approvalAlreadyDecided");
      if (input.decision === "approved") {
        const change = await applyJobStatusChange(tx, {
          workspaceId,
          jobId: request.jobId,
          status: "open",
          actor: { userId: ctx.user.id, email: ctx.user.email },
          source: "approval",
          approvalRequestId: request.id,
          now,
        });
        if (!change.ok) throw new ApprovalAbort(change.code);
        published.effects = change.effects;
      }
      return next;
    });
    await announce({
      name: "job.approval_decided",
      workspaceId,
      actorId: ctx.user.id,
      aggregateType: "job",
      aggregateId: request.jobId,
      payload: { job: { id: request.jobId }, decision: input.decision },
    });
  } catch (error) {
    if (error instanceof ApprovalAbort) return { ok: false, code: error.code };
    throw error;
  }
  await published.effects?.publish();

  await logAuditEvent({
    workspaceId,
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    action: `job.approval_${input.decision}`,
    resourceType: "job",
    resourceId: request.jobId,
    severity: input.decision === "rejected" ? "warning" : "info",
    metadata: { requestId: request.id, comment },
  });
  const oversight = await oversightIds(workspaceId);
  await notify(
    {
      workspaceId: workspaceId,
      // The recipients are already without the actor where they should be.
      actorUserId: null,
      actorId: ctx.user.id,
      surface: "dashboard",
      event: { kind: "team", type: "approval", jobId: request.jobId, recipients: [request.requesterId, ...oversight].filter((id) => id !== ctx.user.id) },
      notificationType: `job.approval_${input.decision}`,
      title: `Job ${input.decision === "approved" ? "approved" : "rejected"}: ${job.title}`,
      body: comment ?? undefined,
      href: `/dashboard/jobs/${request.jobId}`,
      metadata: { jobId: request.jobId, requestId: request.id },
      copy: {
      key: input.decision === "approved" ? "jobApprovalApproved" : "jobApprovalRejected",
      values: { jobTitle: job.title },
    },
      dedupeKey: `approval:${request.id}:${input.decision}`,
    },
  );
  return { ok: true, request: updated, jobTitle: job.title };
}

/** Requester (or an owner/admin) withdraws a pending request. */
export async function cancelJobApproval(input: {
  requestId: string;
}): Promise<ApprovalResult<{ request: JobApprovalRequest }>> {
  const ctx = await requirePermission("jobs:edit");
  const workspaceId = ctx.organization.id;
  const request = await loadRequest(workspaceId, input.requestId);
  if (!request) return { ok: false, code: "approvalNotFound" };
  await requireJobPermission("jobs:edit", request.jobId);
  if (request.requesterId !== ctx.user.id && !roleIsAllPowerful(ctx.roleKey)) {
    return { ok: false, code: "approvalNotAllowed" };
  }
  const now = new Date();
  const [cancelled] = await db
    .update(jobApprovalRequests)
    .set({ status: "cancelled", decidedAt: now, updatedAt: now })
    .where(
      and(
        eq(jobApprovalRequests.id, request.id),
        eq(jobApprovalRequests.status, "pending"),
      ),
    )
    .returning();
  if (!cancelled) return { ok: false, code: "approvalAlreadyDecided" };

  const job = await loadLiveJob(workspaceId, request.jobId);
  await logAuditEvent({
    workspaceId,
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    action: "job.approval_cancelled",
    resourceType: "job",
    resourceId: request.jobId,
    severity: "info",
    metadata: { requestId: request.id },
  });
  await notify(
    {
      workspaceId: workspaceId,
      // The recipients are already without the actor where they should be.
      actorUserId: null,
      actorId: ctx.user.id,
      surface: "dashboard",
      event: { kind: "team", type: "approval", jobId: request.jobId, recipients: [request.approverId].filter((id) => id !== ctx.user.id) },
      notificationType: "job.approval_cancelled",
      title: `Approval request withdrawn: ${job?.title ?? ""}`.trim(),
      href: `/dashboard/jobs/${request.jobId}`,
      metadata: { jobId: request.jobId, requestId: request.id },
      copy: { key: "jobApprovalCancelled", values: { jobTitle: job?.title ?? "" } },
      dedupeKey: `approval:${request.id}:cancelled`,
    },
  );
  return { ok: true, request: cancelled };
}

/** Hand a pending request to another approver. Requester or owner/admin only. */
export async function reassignJobApproval(input: {
  requestId: string;
  approverId: string;
}): Promise<ApprovalResult<{ request: JobApprovalRequest }>> {
  const ctx = await requirePermission("jobs:edit");
  const workspaceId = ctx.organization.id;
  const request = await loadRequest(workspaceId, input.requestId);
  if (!request) return { ok: false, code: "approvalNotFound" };
  await requireJobPermission("jobs:edit", request.jobId);
  if (request.requesterId !== ctx.user.id && !roleIsAllPowerful(ctx.roleKey)) {
    return { ok: false, code: "approvalNotAllowed" };
  }
  if (request.status !== "pending") return { ok: false, code: "approvalAlreadyDecided" };
  if (input.approverId === request.requesterId) {
    return { ok: false, code: "approverIsRequester" };
  }
  const job = await loadLiveJob(workspaceId, request.jobId);
  if (!job) return { ok: false, code: "jobNotFound" };
  const approvers = await listEligibleApprovers(workspaceId, job, request.requesterId);
  if (!approvers.some((approver) => approver.userId === input.approverId)) {
    return { ok: false, code: "approverNotEligible" };
  }

  const [reassigned] = await db
    .update(jobApprovalRequests)
    .set({ approverId: input.approverId, updatedAt: new Date() })
    .where(
      and(
        eq(jobApprovalRequests.id, request.id),
        eq(jobApprovalRequests.status, "pending"),
      ),
    )
    .returning();
  if (!reassigned) return { ok: false, code: "approvalAlreadyDecided" };

  await logAuditEvent({
    workspaceId,
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    action: "job.approval_reassigned",
    resourceType: "job",
    resourceId: job.id,
    severity: "info",
    metadata: {
      requestId: request.id,
      from: request.approverId,
      to: input.approverId,
    },
  });
  await notify(
    {
      workspaceId: workspaceId,
      // The recipients are already without the actor where they should be.
      actorUserId: null,
      actorId: ctx.user.id,
      surface: "dashboard",
      event: { kind: "team", type: "approval", jobId: job.id, recipients: [input.approverId].filter((id) => id !== ctx.user.id) },
      notificationType: "job.approval_requested",
      title: `Approval requested: ${job.title}`,
      body: "Review this job before recruiting starts.",
      href: `/dashboard/jobs/${job.id}`,
      metadata: { jobId: job.id, requestId: request.id },
      copy: { key: "jobApprovalRequested", values: { jobTitle: job.title } },
      dedupeKey: `approval:${request.id}:assigned:${input.approverId}`,
    },
  );
  return { ok: true, request: reassigned };
}

export async function getPendingJobApproval(jobId: string) {
  const { organization } = await getWorkspaceContext();
  const [request] = await db
    .select()
    .from(jobApprovalRequests)
    .where(
      and(
        eq(jobApprovalRequests.workspaceId, organization.id),
        eq(jobApprovalRequests.jobId, jobId),
        eq(jobApprovalRequests.status, "pending"),
      ),
    )
    .orderBy(desc(jobApprovalRequests.createdAt))
    .limit(1);
  return request ?? null;
}

export type JobApprovalSummary = {
  pending: {
    id: string;
    requesterId: string;
    requesterName: string;
    approverId: string;
    approverName: string;
    requestedAt: Date;
  } | null;
  /** The most recent request that ended: its outcome and the approver's note. */
  last: {
    status: "approved" | "rejected" | "cancelled";
    approverName: string;
    comment: string | null;
    decidedAt: Date | null;
  } | null;
};

/** What the job editor shows about approval: the open request and the last outcome. */
export async function getJobApprovalSummary(jobId: string): Promise<JobApprovalSummary> {
  const { organization } = await getWorkspaceContext();
  const requester = db
    .select({ id: user.id, name: user.name })
    .from(user)
    .as("requester");
  const approver = db
    .select({ id: user.id, name: user.name })
    .from(user)
    .as("approver");
  const rows = await db
    .select({
      id: jobApprovalRequests.id,
      status: jobApprovalRequests.status,
      requesterId: jobApprovalRequests.requesterId,
      approverId: jobApprovalRequests.approverId,
      comment: jobApprovalRequests.comment,
      createdAt: jobApprovalRequests.createdAt,
      decidedAt: jobApprovalRequests.decidedAt,
      requesterName: requester.name,
      approverName: approver.name,
    })
    .from(jobApprovalRequests)
    .innerJoin(requester, eq(requester.id, jobApprovalRequests.requesterId))
    .innerJoin(approver, eq(approver.id, jobApprovalRequests.approverId))
    .where(
      and(
        eq(jobApprovalRequests.workspaceId, organization.id),
        eq(jobApprovalRequests.jobId, jobId),
      ),
    )
    .orderBy(desc(jobApprovalRequests.createdAt))
    .limit(5);

  const open = rows.find((row) => row.status === "pending");
  const ended = rows.find((row) => row.status !== "pending");
  return {
    pending: open
      ? {
          id: open.id,
          requesterId: open.requesterId,
          requesterName: open.requesterName,
          approverId: open.approverId,
          approverName: open.approverName,
          requestedAt: open.createdAt,
        }
      : null,
    last:
      ended && ended.status !== "pending"
        ? {
            status: ended.status,
            approverName: ended.approverName,
            comment: ended.comment,
            decidedAt: ended.decidedAt,
          }
        : null,
  };
}
