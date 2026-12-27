import "server-only";

import { randomUUID } from "node:crypto";

import { and, asc, eq, inArray, isNull, lt, notInArray, or, sql } from "drizzle-orm";

import { bulkOperationItems, bulkOperations, db, organization, user, type BulkOperation } from "@harly/db";

import { prepareBulkEmail, type BulkRecipient } from "@/features/candidates/bulk-email";
import { createLogger } from "@/lib/logger";
import { persistDomainEvent, publishPersistedDomainEvents } from "@/server/events/emit";

import { actionOf, mayRun, memberActor } from "./actor";
import { applicationTargets, classify, type Target } from "./classify";
import { runItem } from "./execute";
import { inOperation, itemCounts, operationEmailSent, paramsOf, settleItem, type ItemState } from "./items";
import { sendNotices } from "./notices";
import { APPLICATION_ACTIONS } from "./types";

const log = createLogger("bulk-operations");

/** A worker that stops renewing for this long has died; another takes over. */
export const LEASE_MS = 2 * 60_000;
export const TICK_BUDGET_MS = 20_000;
export const SLICE = 25;
const KEEP_DAYS = 90;

export type TickResult = { processed: number; finished: number };

/**
 * One operation at a time, the workspace and then the operation that waited
 * longest first, so a huge run shares each tick with everyone else's.
 */
async function claim(worker: string, operationId: string | undefined, broken: string[]) {
  return db.transaction(async (tx) => {
    const [next] = await tx
      .select()
      .from(bulkOperations)
      .where(
        and(
          inArray(bulkOperations.status, ["queued", "running"]),
          or(
            isNull(bulkOperations.lockedBy),
            lt(bulkOperations.lockedAt, new Date(Date.now() - LEASE_MS)),
          ),
          operationId ? eq(bulkOperations.id, operationId) : undefined,
          broken.length ? notInArray(bulkOperations.id, broken) : undefined,
        ),
      )
      .orderBy(
        sql`(select max(o.locked_at) from bulk_operations o where o.workspace_id = ${bulkOperations.workspaceId} and o.status in ('queued', 'running')) asc nulls first`,
        sql`${bulkOperations.lockedAt} asc nulls first`,
        asc(bulkOperations.createdAt),
      )
      .limit(1)
      .for("update", { skipLocked: true });
    if (!next) return null;
    const [operation] = await tx
      .update(bulkOperations)
      .set({ status: "running", lockedBy: worker, lockedAt: new Date() })
      .where(eq(bulkOperations.id, next.id))
      .returning();
    return operation ?? null;
  });
}

/** False once another worker holds the operation, or a stop was asked for. */
async function renew(operationId: string, worker: string) {
  const [row] = await db
    .update(bulkOperations)
    .set({ lockedAt: new Date() })
    .where(and(eq(bulkOperations.id, operationId), eq(bulkOperations.lockedBy, worker)))
    .returning({ stop: bulkOperations.cancelRequestedAt });
  return Boolean(row) && !row!.stop;
}

async function saveCounts(operation: BulkOperation) {
  const counts = await itemCounts(operation);
  await db
    .update(bulkOperations)
    .set({ succeeded: counts.done + counts.undone, failed: counts.failed, skipped: counts.skipped })
    .where(eq(bulkOperations.id, operation.id));
  return counts;
}

async function finish(operation: BulkOperation, status: "done" | "failed" | "canceled") {
  if (status === "canceled") {
    await db
      .update(bulkOperationItems)
      .set({ status: "skipped", reasonCode: "canceled", processedAt: new Date() })
      .where(and(inOperation(operation), eq(bulkOperationItems.status, "pending")));
  }
  const counts = await saveCounts(operation);
  // Before the status flips, so a crash here sends them on the next tick; the
  // dedupe keys keep that to once.
  await sendNotices(operation).catch((error: unknown) =>
    log.error({ error, operationId: operation.id }, "bulk notices failed"),
  );
  const event = await db.transaction(async (tx) => {
    const [finished] = await tx
      .update(bulkOperations)
      .set({ status, finishedAt: new Date(), lockedBy: null })
      .where(and(eq(bulkOperations.id, operation.id), inArray(bulkOperations.status, ["queued", "running"])))
      .returning({ id: bulkOperations.id });
    if (!finished) return null;
    return persistDomainEvent(tx, {
      name: "bulk_operation.finished",
      workspaceId: operation.workspaceId,
      actorId: operation.createdById ?? undefined,
      aggregateType: "bulk_operation",
      aggregateId: operation.id,
      payload: {
        operation: { id: operation.id, action: operation.action },
        succeeded: counts.done,
        failed: counts.failed,
        skipped: counts.skipped,
      },
    });
  });
  if (event) await publishPersistedDomainEvents([event]);
}

/** A stop asked while nobody was working on the operation takes effect at once. */
export async function finishIfCanceled(operationId: string) {
  const worker = randomUUID();
  const operation = await claim(worker, operationId, []);
  if (!operation) return;
  if (operation.cancelRequestedAt) await finish(operation, "canceled");
  else await release(operationId, worker);
}

async function release(operationId: string, worker: string) {
  await db
    .update(bulkOperations)
    .set({ lockedBy: null, lockedAt: new Date() })
    .where(and(eq(bulkOperations.id, operationId), eq(bulkOperations.lockedBy, worker)));
}

async function renderRecipients(
  operation: BulkOperation,
  actor: NonNullable<Awaited<ReturnType<typeof memberActor>>>,
  message: { subject: string; body: string },
  candidateIds: string[],
) {
  const [names] = await db
    .select({ company: organization.name, sender: user.name })
    .from(organization)
    .innerJoin(user, eq(user.id, actor.userId))
    .where(eq(organization.id, operation.workspaceId));
  const prepared = await prepareBulkEmail({
    workspaceId: operation.workspaceId,
    actor,
    candidateIds,
    subject: message.subject,
    body: message.body,
    companyName: names?.company ?? "",
    senderName: names?.sender ?? "",
  });
  return new Map<string, BulkRecipient>(
    prepared.recipients.map((recipient) => [recipient.candidateId, recipient]),
  );
}

/** Runs one slice of pending items. Returns how many it looked at. */
async function runSlice(
  claimed: BulkOperation,
  worker: string,
  deadline: number,
  result: TickResult,
): Promise<void> {
  if (claimed.cancelRequestedAt) {
    await finish(claimed, "canceled");
    result.finished += 1;
    return;
  }
  const items = await db
    .select()
    .from(bulkOperationItems)
    .where(and(inOperation(claimed), eq(bulkOperationItems.status, "pending")))
    .orderBy(asc(bulkOperationItems.id))
    .limit(SLICE);
  if (items.length === 0) {
    await finish(claimed, "done");
    result.finished += 1;
    return;
  }

  const params = paramsOf(claimed);
  // Asked again for every slice: a revoked permission or membership stops the run.
  const actor = await memberActor(claimed.workspaceId, claimed.createdById);
  if (!actor || !mayRun(actor, actionOf(params))) {
    await db
      .update(bulkOperationItems)
      .set({ status: "failed", reasonCode: "notAllowed", processedAt: new Date() })
      .where(and(inOperation(claimed), eq(bulkOperationItems.status, "pending")));
    await finish(claimed, "failed");
    result.finished += 1;
    return;
  }

  const onApplication = params.action === "undo" || APPLICATION_ACTIONS.has(params.action);
  const refs = items.map((item) => ({
    candidateId: item.candidateId,
    applicationId: onApplication ? item.applicationId : null,
  }));
  const targets =
    params.action === "undo"
      ? await applicationTargets(actor, refs)
      : await classify(actor, params, refs);
  const emailed = params.action === "undo" && (await operationEmailSent(await sourceOf(claimed, params.sourceId)));
  const recipients =
    params.action === "email"
      ? await renderRecipients(claimed, actor, params, items.map((item) => item.candidateId))
      : null;

  for (const [index, item] of items.entries()) {
    if (Date.now() >= deadline || !(await renew(claimed.id, worker))) return;
    const target = targets[index]!;
    result.processed += 1;
    const reason = leftOut(params.action, item.previous as ItemState | null, target);
    if (reason) await settleItem(db, item.id, "skipped", reason);
    else if (emailed) await settleItem(db, item.id, "skipped", "emailSent");
    else {
      await runItem({
        operation: claimed,
        params,
        actor,
        item,
        target,
        recipient: recipients?.get(item.candidateId),
      });
    }
  }
}

async function sourceOf(operation: BulkOperation, sourceId: string) {
  const [source] = await db
    .select()
    .from(bulkOperations)
    .where(and(eq(bulkOperations.id, sourceId), eq(bulkOperations.workspaceId, operation.workspaceId)));
  return source ?? operation;
}

/** Why an item that was eligible when confirmed no longer is. */
function leftOut(action: string, expected: ItemState | null, target: Target) {
  if (target.reason === "notFound" || target.reason === "anonymized") return target.reason;
  if (expected?.status && (action === "move" || action === "reject" || action === "undo")) {
    if (target.status !== expected.status || target.stageId !== expected.stageId) return "changed";
  }
  return target.reason;
}

/**
 * Works through pending items until the budget is spent. Safe to run from two
 * schedulers and after a request at once.
 */
export async function runBulkTick(
  options: { operationId?: string; budgetMs?: number } = {},
): Promise<TickResult> {
  const deadline = Date.now() + (options.budgetMs ?? TICK_BUDGET_MS);
  const worker = randomUUID();
  const result: TickResult = { processed: 0, finished: 0 };
  const broken: string[] = [];
  while (Date.now() < deadline) {
    const operation = await claim(worker, options.operationId, broken);
    if (!operation) break;
    try {
      await runSlice(operation, worker, deadline, result);
    } catch (error) {
      // Left running: the next tick tries again. Not this one.
      log.error({ error, operationId: operation.id }, "bulk operation slice failed");
      broken.push(operation.id);
    } finally {
      await release(operation.id, worker);
    }
  }
  return result;
}

/** Operations hold message text: gone, with their items, after three months. */
export async function purgeOldOperations(): Promise<number> {
  const rows = await db
    .delete(bulkOperations)
    .where(lt(bulkOperations.finishedAt, new Date(Date.now() - KEEP_DAYS * 24 * 60 * 60_000)))
    .returning({ id: bulkOperations.id });
  return rows.length;
}
