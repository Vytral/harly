import "server-only";

import { and, desc, eq, isNull } from "drizzle-orm";

import {
  bulkOperationItems,
  bulkOperations,
  candidateTags,
  candidates,
  db,
  poolEntries,
  type BulkOperation,
  type BulkOperationItem,
} from "@harly/db";

import {
  ExpectedStateConflictError,
  TransitionError,
  transitionApplications,
  type ApplicationTransition,
  type TransitionErrorCode,
} from "@/features/applications/transitions";
import { assignApplicationOwners } from "@/features/applications/ownership";
import type { BulkRecipient } from "@/features/candidates/bulk-email";
import type { WorkspaceSearchActor } from "@/features/search/scope";
import { ConcurrencyConflictError } from "@/lib/concurrent";
import { enqueueEmailOutbox } from "@/lib/email/outbox-processor";
import { createLogger } from "@/lib/logger";
import { persistTagEvent, publishRecordEvents } from "@/server/events/record-events";
import type { PersistedDomainEvent } from "@/server/events/emit";

import type { Target } from "./classify";
import { settleItem, type ItemState, type StoredParams, type Tx } from "./items";
import type { BulkReason } from "./types";

const log = createLogger("bulk-operations");

/** Another worker settled the item, or a stop was asked for: change nothing. */
class NotOurs extends Error {}
/** The person cannot be acted on any more: change nothing and say why. */
class LeftOut extends Error {
  constructor(readonly reason: BulkReason) {
    super(reason);
  }
}

export type Job = {
  operation: BulkOperation;
  params: StoredParams;
  actor: WorkspaceSearchActor;
  item: BulkOperationItem;
  target: Target;
  /** Email operations: rendered for this slice of people. */
  recipient?: BulkRecipient;
};

/**
 * Takes the item inside the transaction that makes the change. Its row lock
 * makes a second worker wait, then find it settled and roll back.
 *
 * The expected-state check and the email keys stop most repeats, but not all: a
 * worker that stalled past its lease still holds the item as pending, and if
 * someone has since put the person back, or removed the tag, it would act again,
 * with a second history entry, webhook, automation run and email.
 */
async function take(tx: Tx, job: Job, previous?: ItemState) {
  const [running] = await tx
    .select({ stop: bulkOperations.cancelRequestedAt })
    .from(bulkOperations)
    .where(and(eq(bulkOperations.id, job.operation.id), eq(bulkOperations.status, "running")));
  if (!running || running.stop) throw new NotOurs();
  if (!(await settleItem(tx, job.item.id, "done", null, previous))) throw new NotOurs();
  // Erasure or a merge may have happened since the slice was read.
  const [live] = await tx
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, job.operation.workspaceId),
        eq(candidates.id, job.item.candidateId),
        isNull(candidates.deletedAt),
        isNull(candidates.anonymizedAt),
      ),
    )
    .for("share");
  if (!live) throw new LeftOut("anonymized");
}

async function transition(job: Job) {
  const { operation, params, actor, item, target } = job;
  const expected = item.previous as ItemState;
  const what: ApplicationTransition | null =
    params.action === "move"
      ? {
          kind: "move",
          toStageId: params.toStageId,
          fromStageId: expected.stageId,
          notifyCandidate: params.notifyCandidate,
        }
      : params.action === "reject"
        ? {
            kind: "reject",
            rejection: {
              reasonCode: params.reasonCode,
              note: params.note,
              sendEmail: params.sendEmail,
              templateId: params.templateId,
              emailDelayHours: params.emailDelayHours,
            },
          }
        : params.action === "undo" && params.sourceAction === "move"
          ? { kind: "move", toStageId: expected.result!.stageId, notifyCandidate: false }
          : params.action === "undo"
            ? { kind: "reactivate", sendEmail: false }
            : null;
  if (!what) throw new TransitionError("invalidTransition");

  await transitionApplications({
    workspaceId: operation.workspaceId,
    actor: {
      userId: actor.userId,
      // Job scope was checked when the slice was read.
      authorize: async ({ permission }) => {
        if (!actor.permissions.includes(permission)) throw new TransitionError("permissionDenied");
      },
    },
    applicationIds: [target.applicationId!],
    transition: what,
    expected: { stageId: expected.stageId!, status: expected.status as never },
    source: { surface: "dashboard", bulkOperationId: operation.id },
    emails: "queue",
    inTransaction: async (tx, [applied]) => {
      await take(tx, job, {
        ...expected,
        result: params.action === "undo" ? expected.result : {
          stageId: applied!.toStageId,
          status: applied!.application.status,
        },
      });
      // An offer sent since the slice was read is not withdrawn unasked.
      if (
        params.action === "reject" &&
        !params.includeSentOffers &&
        applied!.effects.closedOffers.some((offer) => offer.previousStatus === "sent")
      ) {
        throw new LeftOut("sentOffer");
      }
      if (params.action === "undo") {
        await tx
          .update(bulkOperationItems)
          .set({ status: "undone" })
          .where(
            and(
              eq(bulkOperationItems.workspaceId, operation.workspaceId),
              eq(bulkOperationItems.operationId, params.sourceId),
              eq(bulkOperationItems.applicationId, target.applicationId!),
              eq(bulkOperationItems.status, "done"),
            ),
          );
      }
    },
  });
}

async function assignOwner(job: Job, ownerId: string | null) {
  const { operation, actor, item, target } = job;
  const expected = item.previous as ItemState;
  const result = await assignApplicationOwners({
    workspaceId: operation.workspaceId,
    actorUserId: actor.userId,
    applicationIds: [target.applicationId!],
    ownerId,
    // The new owner hears once, about all of them, when the run ends.
    notifyOwner: false,
    quiet: true,
    inTransaction: async (tx, changed) => {
      if (changed.some((row) => row.ownerId !== (expected.ownerId ?? null))) throw new LeftOut("changed");
      await take(tx, job);
    },
  });
  if (result.changed.length === 0) await settleItem(db, item.id, "skipped", "alreadyOwner");
}

async function addTag(job: Job, label: string) {
  const { operation, actor, item } = job;
  const events: PersistedDomainEvent[] = [];
  await db.transaction(async (tx) => {
    await take(tx, job);
    const [added] = await tx
      .insert(candidateTags)
      .values({
        workspaceId: operation.workspaceId,
        candidateId: item.candidateId,
        label,
        createdById: actor.userId,
      })
      .onConflictDoNothing()
      .returning({ id: candidateTags.id });
    if (!added) throw new LeftOut("alreadyTagged");
    events.push(
      await persistTagEvent(tx, "candidate.tag_added", {
        workspaceId: operation.workspaceId,
        actorId: actor.userId,
        candidateId: item.candidateId,
        tagId: added.id,
      }),
    );
  });
  await publishRecordEvents(events, { quiet: true });
}

async function addToPool(job: Job) {
  const { operation, actor, item } = job;
  await db.transaction(async (tx) => {
    await take(tx, job);
    const theirs = and(
      eq(poolEntries.workspaceId, operation.workspaceId),
      eq(poolEntries.candidateId, item.candidateId),
    );
    // A removal is reversible: bring the latest entry back instead of adding one.
    const [previous] = await tx
      .select({ id: poolEntries.id, removedAt: poolEntries.removedAt })
      .from(poolEntries)
      .where(theirs)
      .orderBy(desc(poolEntries.addedAt), desc(poolEntries.id))
      .limit(1);
    if (previous && !previous.removedAt) throw new LeftOut("alreadyInPool");
    const values = { source: "sourced" as const, addedById: actor.userId, addedAt: new Date() };
    if (previous) {
      await tx
        .update(poolEntries)
        .set({ ...values, jobId: null, reason: null, removedAt: null, updatedAt: new Date() })
        .where(eq(poolEntries.id, previous.id));
      return;
    }
    const added = await tx
      .insert(poolEntries)
      .values({ ...values, workspaceId: operation.workspaceId, candidateId: item.candidateId })
      .onConflictDoNothing()
      .returning({ id: poolEntries.id });
    if (added.length === 0) throw new LeftOut("alreadyInPool");
  });
}

async function removeFromPool(job: Job) {
  const { operation, item } = job;
  await db.transaction(async (tx) => {
    await take(tx, job);
    const removed = await tx
      .update(poolEntries)
      .set({ removedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(poolEntries.workspaceId, operation.workspaceId),
          eq(poolEntries.candidateId, item.candidateId),
          isNull(poolEntries.removedAt),
        ),
      )
      .returning({ id: poolEntries.id });
    if (removed.length === 0) throw new LeftOut("notInPool");
  });
}

async function queueEmail(job: Job) {
  const { operation, actor, item, recipient } = job;
  if (!recipient) throw new LeftOut("cannotEmail");
  await db.transaction(async (tx) => {
    await take(tx, job);
    await enqueueEmailOutbox(
      operation.workspaceId,
      "candidate.bulk",
      {
        candidateId: recipient.candidateId,
        candidateEmail: recipient.email,
        candidateName: recipient.name,
        applicationId: recipient.applicationId,
        subject: recipient.subject,
        bodyHtml: recipient.bodyHtml,
      },
      // One email a person for this run, however often the item is taken up.
      `bulk-candidate:${operation.id}:${item.candidateId}`,
      actor.userId,
      tx as unknown as typeof db,
    );
  });
}

const REFUSED: Partial<Record<TransitionErrorCode, [status: "skipped" | "failed", BulkReason]>> = {
  notFound: ["skipped", "notFound"],
  delayWithSentOffer: ["skipped", "sentOfferDelay"],
  permissionDenied: ["failed", "notAllowed"],
  invalidStage: ["failed", "invalidStage"],
  stage_emails_disabled: ["failed", "emailRule"],
  offerSigningRevocationFailed: ["failed", "signingOffer"],
};

/** Runs one item and records what became of it. Never throws for one person's sake. */
export async function runItem(job: Job): Promise<void> {
  const { params, item } = job;
  try {
    if (params.action === "owner") await assignOwner(job, params.ownerId);
    else if (params.action === "tag") await addTag(job, params.label);
    else if (params.action === "pool") await addToPool(job);
    else if (params.action === "poolRemove") await removeFromPool(job);
    else if (params.action === "email") await queueEmail(job);
    else await transition(job);
  } catch (error) {
    if (error instanceof NotOurs) return;
    if (error instanceof LeftOut) return void (await settleItem(db, item.id, "skipped", error.reason));
    if (error instanceof ExpectedStateConflictError) {
      return void (await settleItem(db, item.id, "skipped", "changed"));
    }
    const refused = error instanceof TransitionError ? REFUSED[error.code] : undefined;
    if (refused) return void (await settleItem(db, item.id, ...refused));
    const conflict = error instanceof ConcurrencyConflictError;
    log.error({ error, operationId: job.operation.id, itemId: item.id }, "bulk item failed");
    await settleItem(db, item.id, "failed", conflict ? "conflict" : "error");
  }
}
