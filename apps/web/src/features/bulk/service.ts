import "server-only";

import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";

import {
  applications,
  bulkOperationItems,
  bulkOperations,
  candidates,
  db,
  effectiveStageKind,
  isTerminalStageKind,
  jobStages,
  jobs,
  user,
  type BulkOperation,
} from "@harly/db";

import { prepareBulkEmail } from "@/features/candidates/bulk-email";
import { decideMany, type DecideInput } from "@/features/comms/decide";
import { isApplicationStatusHidden } from "@/features/comms/email-rules";
import { notify } from "@/features/comms/notify";
import { findUnavailableVariables } from "@/features/email-templates/interpolate";
import { getRejectionTemplate, resolveRejectionReason } from "@/features/rejection-reasons/data";
import { actorHasPermission, candidateScopeSql, jobScopeSql, type WorkspaceSearchActor } from "@/features/search/scope";
import { logAuditEvent } from "@/lib/audit-log";
import { loadResumeAnonymization } from "@/lib/ai/config";
import { getWorkspaceEmailSender } from "@/lib/email";

import { actionOf, mayRun, supervises } from "./actor";
import { classify, moveDestination, upcomingInterviews, workspaceName, type Target, type TargetRef } from "./classify";
import {
  inOperation,
  itemCounts,
  findOperation,
  operationEmailSent,
  orderedId,
  paramsOf,
  type ItemState,
  type StoredParams,
} from "./items";
import { resolveSelection } from "./selection";
import {
  APPLICATION_ACTIONS,
  bulkParamsSchema,
  bulkSelectionSchema,
  MAX_BULK_TARGETS,
  type BulkEmailForecast,
  type BulkErrorCode,
  type BulkOperationAction,
  type BulkOperationStatus,
  type BulkOperationView,
  type BulkOutcome,
  type BulkParams,
  type BulkPreview,
  type BulkReason,
  type BulkSkip,
} from "./types";
import { finishIfCanceled } from "./worker";

const SAMPLE_NAMES = 5;
const CHUNK = 1000;

const refuse = (error: BulkErrorCode) => ({ ok: false as const, error });

/** What must hold for these parameters before anyone is looked at. */
async function checkParams(actor: WorkspaceSearchActor, params: BulkParams): Promise<BulkErrorCode | null> {
  if (params.action === "move") {
    return (await moveDestination(actor, params.toStageId)) ? null : "invalidInput";
  }
  if (params.action === "reject") {
    if (!(await resolveRejectionReason(actor.workspaceId, params.reasonCode, db))) return "invalidInput";
    if (params.sendEmail && typeof params.templateId === "string") {
      if (!(await getRejectionTemplate(actor.workspaceId, params.templateId, db))) return "invalidInput";
    }
  }
  if (params.action === "email") {
    if (findUnavailableVariables(`${params.subject}\n${params.body}`, "general").length > 0) {
      return "variableUnavailable";
    }
    if (!(await getWorkspaceEmailSender(actor.workspaceId))) return "noEmailSender";
  }
  return null;
}

function skippedGroups(targets: readonly Target[], noApplication: number): BulkSkip[] {
  const groups = new Map<BulkReason, BulkSkip>();
  const add = (reason: BulkReason, count: number, name: string) => {
    const group = groups.get(reason) ?? { reason, count: 0, names: [] };
    group.count += count;
    if (name && group.names.length < SAMPLE_NAMES) group.names.push(name);
    groups.set(reason, group);
  };
  if (noApplication > 0) add("noApplication", noApplication, "");
  for (const target of targets) if (target.reason) add(target.reason, 1, target.name);
  return [...groups.values()];
}

async function forecast(
  actor: WorkspaceSearchActor,
  params: BulkParams,
  eligible: readonly Target[],
): Promise<BulkEmailForecast | null> {
  if (params.action === "email") {
    return { byDefault: eligible.length, ifAsked: eligible.length, blocked: 0 };
  }
  if (params.action !== "move" && params.action !== "reject") return null;
  const statusHidden = await isApplicationStatusHidden(actor.workspaceId);
  const count = async (choice: "default" | "send") => {
    let sent = 0;
    let blocked = 0;
    for (let at = 0; at < eligible.length; at += CHUNK) {
      const decisions = await decideMany(
        eligible.slice(at, at + CHUNK).map((target): DecideInput => ({
          workspaceId: actor.workspaceId,
          actorUserId: actor.userId,
          surface: "dashboard",
          choice,
          event:
            params.action === "move"
              ? {
                  kind: "stage_move",
                  applicationId: target.applicationId!,
                  fromStageId: target.stageId,
                  toStageId: params.toStageId,
                  fromStatus: "active",
                }
              : {
                  kind: "rejection",
                  applicationId: target.applicationId!,
                  toStageId: target.stageId!,
                  fromStatus: "active",
                },
        })),
        db,
        { team: false },
      );
      for (const { candidate } of decisions) {
        if (candidate?.send) sent += 1;
        else if (candidate?.reason === "suppressed") blocked += 1;
      }
    }
    return { sent: params.action === "move" && statusHidden ? 0 : sent, blocked };
  };
  if (params.action === "reject") {
    // Everyone not blocked gets the email, or nobody does: the dialog chose.
    const asked = params.sendEmail ? await count("send") : { sent: 0, blocked: 0 };
    return { byDefault: asked.sent, ifAsked: asked.sent, blocked: asked.blocked };
  }
  const [byDefault, ifAsked] = [await count("default"), await count("send")];
  return { byDefault: byDefault.sent, ifAsked: ifAsked.sent, blocked: ifAsked.blocked };
}

/** People an unfinished operation of this workspace still has to act on. */
async function busyWith(workspaceId: string, candidateIds: readonly string[]) {
  const rows = await db
    .selectDistinct({ candidateId: bulkOperationItems.candidateId })
    .from(bulkOperationItems)
    .innerJoin(bulkOperations, eq(bulkOperations.id, bulkOperationItems.operationId))
    .where(
      and(
        eq(bulkOperations.workspaceId, workspaceId),
        inArray(bulkOperations.status, ["queued", "running"]),
        eq(bulkOperationItems.status, "pending"),
      ),
    );
  const busy = new Set(rows.map((row) => row.candidateId));
  return candidateIds.filter((id) => busy.has(id)).length;
}

/**
 * The open stages a selection can be moved to, when every application in it
 * belongs to one job; none otherwise.
 */
export async function moveStages(actor: WorkspaceSearchActor, input: unknown) {
  const selection = bulkSelectionSchema.safeParse(input);
  if (!selection.success || !mayRun(actor, "move")) return [];
  const { refs, tooMany } = await resolveSelection(actor, "move", selection.data);
  if (tooMany || refs.length === 0) return [];
  const jobRows = await db
    .selectDistinct({ jobId: applications.jobId })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, actor.workspaceId),
        inArray(applications.id, refs.map((ref) => ref.applicationId!)),
      ),
    )
    .limit(2);
  if (jobRows.length !== 1) return [];
  const stages = await db
    .select()
    .from(jobStages)
    .innerJoin(jobs, eq(jobs.id, jobStages.jobId))
    .where(
      and(
        eq(jobStages.workspaceId, actor.workspaceId),
        eq(jobStages.jobId, jobRows[0]!.jobId),
        isNull(jobStages.archivedAt),
        isNull(jobs.deletedAt),
        jobScopeSql(actor),
      ),
    )
    .orderBy(asc(jobStages.order));
  return stages.flatMap(({ job_stages: stage }) =>
    isTerminalStageKind(effectiveStageKind(stage)) ? [] : [{ id: stage.id, name: stage.name }],
  );
}

export async function previewBulk(
  actor: WorkspaceSearchActor,
  input: { params: unknown; selection: unknown },
): Promise<BulkOutcome<BulkPreview>> {
  const parsed = bulkParamsSchema.safeParse(input.params);
  const selection = bulkSelectionSchema.safeParse(input.selection);
  if (!parsed.success || !selection.success) return refuse("invalidInput");
  const params = parsed.data;
  if (!mayRun(actor, params.action)) return refuse("notAllowed");
  const problem = await checkParams(actor, params);
  if (problem) return refuse(problem);

  const selected = await resolveSelection(actor, params.action, selection.data);
  if (selected.tooMany) return refuse("tooMany");
  const targets = await classify(actor, params, selected.refs);
  const eligible = targets.filter((target) => !target.reason);
  const visible = targets.filter((target) => target.reason !== "notFound");
  const onApplication = APPLICATION_ACTIONS.has(params.action);

  let sample: BulkPreview["sample"] = null;
  const first = eligible[0];
  if (params.action === "email" && first && !(await loadResumeAnonymization(actor.workspaceId))) {
    const [sender] = await db.select({ name: user.name }).from(user).where(eq(user.id, actor.userId));
    const { recipients } = await prepareBulkEmail({
      workspaceId: actor.workspaceId,
      actor,
      candidateIds: [first.candidateId],
      subject: params.subject,
      body: params.body,
      companyName: await workspaceName(actor.workspaceId),
      senderName: sender?.name ?? "",
    });
    const [recipient] = recipients;
    if (recipient) {
      sample = { name: recipient.name, subject: recipient.subject, body: recipient.bodyText };
    }
  }

  return {
    ok: true,
    value: {
      total: visible.length + selected.noApplication,
      eligible: eligible.length,
      skipped: skippedGroups(targets, selected.noApplication),
      ids: visible.map((target) => (onApplication ? target.applicationId! : target.candidateId)),
      versions: visible.map((target) => target.changedAt?.getTime() ?? 0),
      email: await forecast(actor, params, eligible),
      interviews:
        params.action === "reject"
          ? await upcomingInterviews(actor.workspaceId, eligible.map((t) => t.applicationId!))
          : 0,
      sentOffers: targets.filter((target) => target.sentOffer).length,
      busy: await busyWith(actor.workspaceId, eligible.map((target) => target.candidateId)),
      sample,
    },
  };
}

type NewItem = {
  candidateId: string;
  applicationId: string | null;
  reason: BulkReason | null;
  previous: ItemState | null;
};

/** The operation and its items, or the one the same confirmation already made. */
async function createOperation(
  actor: WorkspaceSearchActor,
  input: { action: BulkOperationAction; params: StoredParams; idempotencyKey: string; items: NewItem[] },
): Promise<{ id: string; created: boolean }> {
  const created = await db.transaction(async (tx) => {
    // Two people may ask to undo one run at once: they queue here, one wins.
    if (input.params.action === "undo") {
      await tx
        .select({ id: bulkOperations.id })
        .from(bulkOperations)
        .where(eq(bulkOperations.id, input.params.sourceId))
        .for("update");
      if (await findUndo(actor.workspaceId, input.params.sourceId, tx)) return null;
    }
    const [operation] = await tx
      .insert(bulkOperations)
      .values({
        workspaceId: actor.workspaceId,
        createdById: actor.userId,
        action: input.action,
        params: input.params,
        total: input.items.length,
        skipped: input.items.filter((item) => item.reason).length,
        idempotencyKey: input.idempotencyKey,
      })
      .onConflictDoNothing()
      .returning({ id: bulkOperations.id });
    if (!operation) return null;
    for (let at = 0; at < input.items.length; at += CHUNK) {
      await tx.insert(bulkOperationItems).values(
        input.items.slice(at, at + CHUNK).map((item, index) => ({
          id: orderedId(at + index),
          workspaceId: actor.workspaceId,
          operationId: operation.id,
          candidateId: item.candidateId,
          applicationId: item.applicationId,
          status: item.reason ? ("skipped" as const) : ("pending" as const),
          reasonCode: item.reason,
          previous: item.previous,
        })),
      );
    }
    return operation.id;
  });
  if (created) {
    await logAuditEvent({
      workspaceId: actor.workspaceId,
      actorId: actor.userId,
      action: "bulk_operation.started",
      resourceType: "bulk_operation",
      resourceId: created,
      metadata: { bulkAction: input.action, count: input.items.length },
    });
    return { id: created, created: true };
  }
  const existing =
    input.params.action === "undo"
      ? await findUndo(actor.workspaceId, input.params.sourceId)
      : await findByKey(actor, input.idempotencyKey);
  if (!existing) throw new Error("Bulk operation could not be created.");
  return { id: existing.id, created: false };
}

async function findByKey(actor: WorkspaceSearchActor, idempotencyKey: string) {
  const [row] = await db
    .select({ id: bulkOperations.id })
    .from(bulkOperations)
    .where(
      and(
        eq(bulkOperations.workspaceId, actor.workspaceId),
        eq(bulkOperations.createdById, actor.userId),
        eq(bulkOperations.idempotencyKey, idempotencyKey),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function startBulk(
  actor: WorkspaceSearchActor,
  input: { params: unknown; ids: string[]; versions: number[]; idempotencyKey: string },
): Promise<BulkOutcome<{ operationId: string }>> {
  const parsed = bulkParamsSchema.safeParse(input.params);
  if (
    !parsed.success ||
    !Array.isArray(input.ids) ||
    input.ids.length === 0 ||
    input.ids.length > MAX_BULK_TARGETS ||
    !Array.isArray(input.versions) ||
    input.versions.length !== input.ids.length ||
    !/^[\w-]{8,100}$/.test(input.idempotencyKey)
  ) {
    return refuse("invalidInput");
  }
  const params = parsed.data;
  if (!mayRun(actor, params.action)) return refuse("notAllowed");
  const already = await findByKey(actor, input.idempotencyKey);
  if (already) return { ok: true, value: { operationId: already.id } };
  const problem = await checkParams(actor, params);
  if (problem) return refuse(problem);

  const onApplication = APPLICATION_ACTIONS.has(params.action);
  const reviewed = new Map(input.ids.map((id, index) => [id, input.versions[index]]));
  const refs: TargetRef[] = [...reviewed.keys()].map((id) =>
    onApplication ? { candidateId: null, applicationId: id } : { candidateId: id, applicationId: null },
  );
  const targets = await classify(actor, params, refs);
  const items = targets
    // Out of reach: neither stored nor named.
    .filter((target) => target.reason !== "notFound")
    .map((target): NewItem => ({
      candidateId: target.candidateId,
      applicationId: target.applicationId,
      reason:
        target.reason ??
        (onApplication && target.changedAt?.getTime() !== reviewed.get(target.applicationId!)
          ? "changed"
          : null),
      previous: onApplication
        ? { stageId: target.stageId!, status: target.status!, ownerId: target.ownerId }
        : null,
    }));
  if (!items.some((item) => !item.reason)) return refuse("nothingToDo");
  const operation = await createOperation(actor, {
    action: params.action,
    params,
    idempotencyKey: input.idempotencyKey,
    items,
  });
  return { ok: true, value: { operationId: operation.id } };
}

const UNDOABLE = new Set(["move", "reject"]);
const FINISHED: BulkOperationStatus[] = ["done", "failed", "canceled"];

const undoKey = (operationId: string) => `undo:${operationId}`;

/** The undo of a run, whoever asked for it. */
async function findUndo(workspaceId: string, sourceId: string, database: Pick<typeof db, "select"> = db) {
  const [row] = await database
    .select({ id: bulkOperations.id })
    .from(bulkOperations)
    .where(
      and(
        eq(bulkOperations.workspaceId, workspaceId),
        eq(bulkOperations.action, "undo"),
        eq(bulkOperations.idempotencyKey, undoKey(sourceId)),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** An operation this person may see: their own, or any one if they supervise. */
async function visibleOperation(actor: WorkspaceSearchActor, id: string) {
  const operation = await findOperation(actor.workspaceId, id);
  if (!operation) return null;
  return operation.createdById === actor.userId || (await supervises(actor)) ? operation : null;
}

async function viewOf(actor: WorkspaceSearchActor, operation: BulkOperation): Promise<BulkOperationView> {
  const counts = await itemCounts(operation);
  let undo: BulkOperationView["undo"] = "none";
  if (
    UNDOABLE.has(operation.action) &&
    mayRun(actor, actionOf({ action: "undo", sourceId: operation.id, sourceAction: operation.action as "move" })) &&
    FINISHED.includes(operation.status) &&
    counts.done > 0 &&
    !(await findUndo(actor.workspaceId, operation.id))
  ) {
    undo = (await operationEmailSent(operation)) ? "emailSent" : "available";
  }
  const self = operation.createdById === actor.userId;
  const [creator] =
    !self && operation.createdById
      ? await db.select({ name: user.name }).from(user).where(eq(user.id, operation.createdById)).limit(1)
      : [];
  return {
    startedBy: { self, name: creator?.name ?? null },
    id: operation.id,
    action: operation.action as BulkOperationAction,
    status: operation.status,
    total: operation.total,
    // An undone item was done by this operation.
    done: counts.done + counts.undone,
    skipped: counts.skipped,
    failed: counts.failed,
    pending: counts.pending,
    canceling: Boolean(operation.cancelRequestedAt) && !FINISHED.includes(operation.status),
    undo,
    createdAt: operation.createdAt.toISOString(),
  };
}

const LISTED_FOR_MS = 24 * 60 * 60_000;

/**
 * Operations still running or started in the last day: the viewer's own, and
 * everyone's for a supervisor.
 */
export async function listBulk(actor: WorkspaceSearchActor): Promise<BulkOperationView[]> {
  const everyone = await supervises(actor);
  const active = inArray(bulkOperations.status, ["queued", "running"]);
  const rows = await db
    .select()
    .from(bulkOperations)
    .where(
      and(
        eq(bulkOperations.workspaceId, actor.workspaceId),
        everyone ? undefined : eq(bulkOperations.createdById, actor.userId),
        or(active, gt(bulkOperations.createdAt, new Date(Date.now() - LISTED_FOR_MS))),
      ),
    )
    // What can still be stopped is never pushed off the list by what is over.
    .orderBy(desc(sql`${active}`), desc(bulkOperations.createdAt))
    .limit(10);
  return Promise.all(rows.map((row) => viewOf(actor, row)));
}

export async function getBulk(actor: WorkspaceSearchActor, id: string): Promise<BulkOperationView | null> {
  const operation = await visibleOperation(actor, id);
  return operation ? viewOf(actor, operation) : null;
}

export type BulkResultRow = {
  id: string;
  candidateId: string | null;
  /** Empty when the viewer can no longer see the person, or they were erased. */
  name: string;
  status: "done" | "skipped" | "failed";
  reason: BulkReason | null;
};

const LISTED_PROBLEMS = 2000;
const LISTED_DONE = 200;

/** Everyone who failed or was skipped, and the first of those done. */
export async function getBulkRows(actor: WorkspaceSearchActor, id: string): Promise<BulkResultRow[]> {
  const operation = await visibleOperation(actor, id);
  if (!operation) return [];
  const names = actorHasPermission(actor, "candidates:view");
  const read = (statuses: ("done" | "undone" | "skipped" | "failed")[], limit: number) =>
    db
      .select({
        id: bulkOperationItems.id,
        status: bulkOperationItems.status,
        reason: bulkOperationItems.reasonCode,
        candidateId: candidates.id,
        firstName: candidates.firstName,
        lastName: candidates.lastName,
      })
      .from(bulkOperationItems)
      .leftJoin(
        candidates,
        and(
          eq(candidates.id, bulkOperationItems.candidateId),
          eq(candidates.workspaceId, actor.workspaceId),
          isNull(candidates.deletedAt),
          isNull(candidates.anonymizedAt),
          candidateScopeSql(actor, candidates.id),
        ),
      )
      .where(and(inOperation(operation), inArray(bulkOperationItems.status, statuses)))
      .orderBy(asc(bulkOperationItems.id))
      .limit(limit);
  const rows = [
    ...(await read(["failed", "skipped"], LISTED_PROBLEMS)),
    ...(await read(["done", "undone"], LISTED_DONE)),
  ];
  return rows.map((row) => ({
    id: row.id,
    candidateId: names ? row.candidateId : null,
    name: names && row.candidateId ? `${row.firstName} ${row.lastName}`.trim() : "",
    status: row.status === "failed" ? "failed" : row.status === "skipped" ? "skipped" : "done",
    reason: row.reason as BulkReason | null,
  }));
}

/**
 * Stops before the next person. What is already done stays done. Whoever
 * supervises may stop anyone's run, and its author is told.
 */
export async function cancelBulk(actor: WorkspaceSearchActor, id: string): Promise<boolean> {
  const operation = await visibleOperation(actor, id);
  if (!operation || !["queued", "running"].includes(operation.status)) return false;
  const [stopped] = await db
    .update(bulkOperations)
    .set({ cancelRequestedAt: new Date() })
    .where(
      and(
        eq(bulkOperations.id, id),
        inArray(bulkOperations.status, ["queued", "running"]),
        isNull(bulkOperations.cancelRequestedAt),
      ),
    )
    .returning({ id: bulkOperations.id });
  if (stopped) {
    await logAuditEvent({
      workspaceId: actor.workspaceId,
      actorId: actor.userId,
      action: "bulk_operation.stopped",
      resourceType: "bulk_operation",
      resourceId: id,
      metadata: { bulkAction: operation.action, startedBy: operation.createdById },
    });
    if (operation.createdById && operation.createdById !== actor.userId) {
      await tellAuthor(actor, id, operation.createdById);
    }
  }
  await finishIfCanceled(id);
  return true;
}

async function tellAuthor(actor: WorkspaceSearchActor, operationId: string, authorId: string) {
  const [stopper] = await db.select({ name: user.name }).from(user).where(eq(user.id, actor.userId));
  await notify({
    workspaceId: actor.workspaceId,
    actorUserId: actor.userId,
    surface: "system",
    event: { kind: "team", type: "operations", recipients: [authorId], ownRecord: true },
    notificationType: "bulk.stopped",
    href: `/dashboard/candidates?bulk=${operationId}`,
    copy: { key: "bulkStopped", values: { actorName: stopper?.name ?? "" } },
    dedupeKey: `bulk-stopped:${operationId}`,
  });
}

export async function retryBulk(actor: WorkspaceSearchActor, id: string): Promise<boolean> {
  const operation = await findOperation(actor.workspaceId, id);
  // A retry runs as the author, so only they ask for it.
  if (!operation || operation.createdById !== actor.userId) return false;
  if (!mayRun(actor, actionOf(paramsOf(operation)))) return false;
  if ((await itemCounts(operation)).failed === 0) return false;
  return db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(bulkOperations)
      .set({ status: "queued", finishedAt: null, cancelRequestedAt: null, lockedBy: null })
      .where(and(eq(bulkOperations.id, id), inArray(bulkOperations.status, FINISHED)))
      .returning({ id: bulkOperations.id });
    if (!claimed) return false;
    await tx
      .update(bulkOperationItems)
      .set({ status: "pending", reasonCode: null, processedAt: null })
      .where(and(inOperation(operation), eq(bulkOperationItems.status, "failed")));
    return true;
  });
}

/**
 * Puts back what a move or rejection changed, as an operation of its own. Each
 * application must still be where the run left it, and none of its email sent.
 */
export async function undoBulk(
  actor: WorkspaceSearchActor,
  id: string,
): Promise<BulkOutcome<{ operationId: string }>> {
  const source = await visibleOperation(actor, id);
  if (!source || !UNDOABLE.has(source.action) || !FINISHED.includes(source.status)) {
    return refuse("notFound");
  }
  const params = paramsOf(source);
  const action = source.action as "move" | "reject";
  if (!mayRun(actor, actionOf({ action: "undo", sourceId: id, sourceAction: action }))) {
    return refuse("notAllowed");
  }
  const already = await findUndo(actor.workspaceId, source.id);
  if (already) return { ok: true, value: { operationId: already.id } };
  if (await operationEmailSent(source)) return refuse("emailSent");

  const done = await db
    .select({
      candidateId: bulkOperationItems.candidateId,
      applicationId: bulkOperationItems.applicationId,
      previous: bulkOperationItems.previous,
      live: applications.id,
    })
    .from(bulkOperationItems)
    .innerJoin(
      applications,
      and(
        eq(applications.id, bulkOperationItems.applicationId),
        eq(applications.workspaceId, actor.workspaceId),
      ),
    )
    .where(and(inOperation(source), eq(bulkOperationItems.status, "done")))
    .orderBy(asc(bulkOperationItems.id));
  if (done.length === 0 || params.action === "undo") return refuse("nothingToDo");
  const operation = await createOperation(actor, {
    action: "undo",
    params: { action: "undo", sourceId: source.id, sourceAction: action },
    idempotencyKey: undoKey(source.id),
    items: done.map((row): NewItem => {
      const before = row.previous as ItemState;
      return {
        candidateId: row.candidateId,
        applicationId: row.applicationId,
        reason: null,
        // Expected: what the run left. Restored: what it found.
        previous: { ...before.result, result: { stageId: before.stageId!, status: before.status! } },
      };
    }),
  });
  return { ok: true, value: { operationId: operation.id } };
}
