import "server-only";

import { and, eq, sql } from "drizzle-orm";

import { db, domainEventOutbox, emailOutbox, mailMessages, tasks } from "@harly/db";

import { createLogger } from "@/lib/logger";

import { emitDomainEvent, persistDomainEvent, publishPersistedDomainEvents, type DomainEventInput } from "./emit";
import type { DomainEventName } from "./registry";
import { runOfEffect } from "./run-of";

/**
 * Events of the product itself that integrators can subscribe to. Ids, codes
 * and times only. Recording one never fails the work it reports.
 */

const log = createLogger("product-events");

/** After the change it reports has committed. */
export async function announce(input: DomainEventInput, database: typeof db = db): Promise<void> {
  try {
    await emitDomainEvent(input, database);
  } catch (error) {
    log.error({ error, event: input.name, workspaceId: input.workspaceId }, "event could not be recorded");
  }
}

/** Records `input` unless an event of this name already matches `same`, whoever races. */
async function announceOnce(
  input: DomainEventInput,
  lock: string,
  same: ReturnType<typeof sql>,
  database: typeof db = db,
): Promise<void> {
  try {
    const event = await database.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${input.name}:${input.workspaceId}:${lock}`}, 0))`);
      const [known] = await tx
        .select({ id: domainEventOutbox.id })
        .from(domainEventOutbox)
        .where(
          and(
            eq(domainEventOutbox.workspaceId, input.workspaceId),
            eq(domainEventOutbox.eventName, input.name satisfies DomainEventName),
            same,
          ),
        )
        .limit(1);
      return known ? null : persistDomainEvent(tx, input);
    });
    if (event) await publishPersistedDomainEvents([event], database);
  } catch (error) {
    log.error({ error, event: input.name, workspaceId: input.workspaceId }, "event could not be recorded");
  }
}

const DELIVERY_EPISODE_MS = 24 * 3_600_000;

/**
 * `email.delivery_failed`, once per episode for one person (and for all mail
 * about nobody): again only after mail has got through and a day has passed, so
 * a mail server that is down, or an automation answering a failure with another
 * email, cannot repeat itself. No address.
 */
export async function announceDeliveryFailure(input: {
  workspaceId: string;
  /** The queued email, or the stored message for mail sent from the composer. */
  outboxId?: string | null;
  mailMessageId?: string | null;
  problem: "failed" | "bounced" | "complained";
}): Promise<void> {
  try {
    const [queued] = input.outboxId
      ? await db
          .select({
            kind: emailOutbox.kind,
            candidateId: emailOutbox.candidateId,
            applicationId: emailOutbox.applicationId,
            dedupeKey: emailOutbox.dedupeKey,
          })
          .from(emailOutbox)
          .where(and(eq(emailOutbox.workspaceId, input.workspaceId), eq(emailOutbox.id, input.outboxId)))
      : [];
    const [composed] = !queued && input.mailMessageId
      ? await db
          .select({ candidateId: mailMessages.candidateId, applicationId: mailMessages.applicationId })
          .from(mailMessages)
          .where(and(eq(mailMessages.workspaceId, input.workspaceId), eq(mailMessages.id, input.mailMessageId)))
      : [];
    const about = queued ?? composed;
    if (!about) return;
    const candidateId = about.candidateId ?? undefined;
    const runId = await runOfEffect(input.workspaceId, queued?.dedupeKey);
    const theirs = candidateId
      ? sql`${domainEventOutbox.payload}->>'candidateId' = ${candidateId}`
      : sql`${domainEventOutbox.payload}->>'candidateId' is null`;
    const reached = candidateId
      ? sql`o."candidate_id" = ${candidateId}`
      : sql`o."candidate_id" is null`;
    // The episode lasts until mail gets through again, and a day at the least.
    const sameEpisode = sql`${theirs} and (${domainEventOutbox.createdAt} > ${new Date(Date.now() - DELIVERY_EPISODE_MS).toISOString()}::timestamptz or not exists (select 1 from "email_outbox" o where o."workspace_id" = ${input.workspaceId} and ${reached} and o."status" = 'sent' and o."sent_at" > ${domainEventOutbox.createdAt}))`;
    await announceOnce(
      {
        name: "email.delivery_failed",
        workspaceId: input.workspaceId,
        automationParentRunId: runId,
        ...(candidateId ? { aggregateType: "candidate", aggregateId: candidateId } : {}),
        payload: {
          outboxId: (input.outboxId ?? input.mailMessageId)!,
          kind: queued?.kind ?? "message",
          problem: input.problem,
          ...(candidateId ? { candidateId } : {}),
          ...(about.applicationId ? { applicationId: about.applicationId } : {}),
        },
      },
      candidateId ?? "-",
      sameEpisode,
    );
  } catch (error) {
    log.error({ error, workspaceId: input.workspaceId }, "delivery failure could not be recorded");
  }
}

/** `task.due`, once for one task and day, whoever notices it first. */
export async function announceTaskDue(workspaceId: string, taskId: string): Promise<void> {
  try {
    const [task] = await db
      .select({
        kind: tasks.kind,
        ownerId: tasks.ownerId,
        dueDate: tasks.dueDate,
        candidateId: tasks.candidateId,
        applicationId: tasks.applicationId,
        effect: tasks.workflowEffectId,
      })
      .from(tasks)
      .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, taskId)));
    if (!task?.dueDate) return;
    // A task an automation made carries its run, so it cannot start that automation again.
    const runId = await runOfEffect(workspaceId, task.effect);
    const day = task.dueDate.toISOString().slice(0, 10);
    await announceOnce(
      {
        name: "task.due",
        workspaceId,
        aggregateType: "task",
        aggregateId: taskId,
        automationParentRunId: runId,
        payload: {
          task: { id: taskId, kind: task.kind === "follow_up" ? "follow_up" : "task", ownerId: task.ownerId, dueDate: day },
          ...(task.candidateId ? { candidate: { id: task.candidateId } } : {}),
          ...(task.applicationId ? { application: { id: task.applicationId } } : {}),
        },
      },
      `${taskId}:${day}`,
      sql`${domainEventOutbox.aggregateId} = ${taskId} and ${domainEventOutbox.payload}->'task'->>'dueDate' = ${day}`,
    );
  } catch (error) {
    log.error({ error, workspaceId, taskId }, "due task could not be recorded");
  }
}

/** `integration.state_changed`: when an episode is announced, and when it ends. */
export async function announceIntegrationState(
  workspaceId: string,
  change: { integration: string; from: string; to: string; reason: string },
): Promise<void> {
  await announce({
    name: "integration.state_changed",
    workspaceId,
    payload: change,
  });
}
