import "server-only";

import { and, eq } from "drizzle-orm";

import { applications, candidates, db, workflowRuns } from "@harly/db";

import { rejectionNotices } from "@/features/portal/rejection-visibility";

import { resolveAutomationTarget, targetFromTrigger, type AutomationTarget } from "./registry";
import { ACTION_CANDIDATE_VISIBILITY, REJECTION_HOLD_CODES } from "./rejection-hold-policy";
import type { ActionType } from "./schema";

/** Database side of `rejection-hold-policy.ts`. */

export type RejectionHold =
  /** Ask again then; nothing has been attempted. */
  | { kind: "wait"; until: Date; code: string }
  /** The step must not run at all. */
  | { kind: "drop"; code: string };

/** Lets the rejection email go out before whatever the automation does. */
const EMAIL_GRACE_MS = 5 * 60_000;
/** Nothing wakes a run when that email leaves, so once it is due it asks again this often. */
const RECHECK_MS = 60_000;
/** Stops a corrupt parent chain; dispatch limits real ones to fewer. */
const MAX_ANCESTORS = 20;

type Run = {
  parentRunId: string | null;
  triggerEvent: string;
  triggerPayload: unknown;
};

/**
 * Applications whose rejection started this run, or a run that led to it.
 * (Automations reject without delaying the email, so they never hold one.)
 */
async function rejectionsBehind(
  database: typeof db,
  workspaceId: string,
  run: Run,
): Promise<Set<string>> {
  const found = new Set<string>();
  let current: Run | undefined = run;
  for (let depth = 0; current && depth < MAX_ANCESTORS; depth += 1) {
    const payload = (current.triggerPayload ?? {}) as Record<string, unknown>;
    const { applicationId } = targetFromTrigger(payload);
    if (
      applicationId &&
      (current.triggerEvent === "application.rejected" ||
        payload.toStatus === "rejected" ||
        (current.triggerEvent === "application.stage_changed" && payload.status === "rejected"))
    ) {
      found.add(applicationId);
    }
    if (!current.parentRunId) break;
    [current] = await database
      .select({
        parentRunId: workflowRuns.parentRunId,
        triggerEvent: workflowRuns.triggerEvent,
        triggerPayload: workflowRuns.triggerPayload,
      })
      .from(workflowRuns)
      .where(and(eq(workflowRuns.workspaceId, workspaceId), eq(workflowRuns.id, current.parentRunId)))
      .limit(1);
  }
  return found;
}

async function writesToCandidate(
  database: typeof db,
  workspaceId: string,
  candidateId: string | null,
  input: Record<string, unknown>,
): Promise<boolean> {
  const requested = typeof input.toEmail === "string" ? input.toEmail.trim().toLowerCase() : "";
  if (!requested) return true;
  if (!candidateId) return false;
  const [candidate] = await database
    .select({ email: candidates.email })
    .from(candidates)
    .where(and(eq(candidates.workspaceId, workspaceId), eq(candidates.id, candidateId)))
    .limit(1);
  return candidate?.email.toLowerCase() === requested;
}

/**
 * Whether a step must wait for, or give up because of, a delayed rejection.
 * Ask right before running the step.
 *
 * A rejection committed after this answer is not a leak: the step was due while
 * the application was still open, which is what the candidate keeps seeing.
 * Steps caused by a rejection only exist once it is committed.
 */
export async function rejectionHold(request: {
  database?: typeof db;
  workspaceId: string;
  run: Run;
  actionType: ActionType;
  input: Record<string, unknown>;
  /** Input names that replace the trigger's target for this step. */
  targetFields: readonly (keyof AutomationTarget)[];
  now?: Date;
}): Promise<RejectionHold | null> {
  const { workspaceId, actionType, input } = request;
  const database = request.database ?? db;
  const visibility = ACTION_CANDIDATE_VISIBILITY[actionType];
  if (visibility === "internal") return null;

  const payload = (request.run.triggerPayload ?? {}) as Record<string, unknown>;
  const resolved = await resolveAutomationTarget({
    workspaceId,
    database,
    payload,
    actionInput: input,
    targetFields: request.targetFields,
  });
  // An invalid target fails in the step itself.
  const target = resolved.ok ? resolved.target : targetFromTrigger(payload);
  if (
    visibility === "email" &&
    !(await writesToCandidate(database, workspaceId, target.candidateId, input))
  ) {
    return null;
  }

  const behind = await rejectionsBehind(database, workspaceId, request.run);
  const concerned = new Set(behind);
  if (target.applicationId) concerned.add(target.applicationId);
  // Erasure reaches every application of the candidate, as does a step that names none.
  if (target.candidateId && (!target.applicationId || actionType === "erase_candidate_data")) {
    const rows = await database
      .select({ id: applications.id })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, workspaceId),
          eq(applications.candidateId, target.candidateId),
        ),
      );
    for (const row of rows) concerned.add(row.id);
  }

  const now = request.now ?? new Date();
  let until: Date | null = null;
  // Not `pendingRejectionNotices`, which forgets a cancelled email once its time
  // has passed although the candidate is never told.
  for (const [applicationId, notice] of await rejectionNotices(workspaceId, [...concerned])) {
    if (notice.email_status === "sent") continue;
    if (notice.application_status !== "rejected") {
      if (behind.has(applicationId)) return { kind: "drop", code: REJECTION_HOLD_CODES.withdrawn };
    } else if (notice.email_status === "cancelled") {
      if (notice.held) return { kind: "drop", code: REJECTION_HOLD_CODES.cancelled };
    } else {
      const due = new Date(notice.notice_at).getTime();
      const release = due + EMAIL_GRACE_MS;
      if (release <= now.getTime()) continue;
      const next = Math.min(release, Math.max(due, now.getTime()) + RECHECK_MS);
      if (!until || next > until.getTime()) until = new Date(next);
    }
  }
  return until ? { kind: "wait", until, code: REJECTION_HOLD_CODES.waiting } : null;
}
