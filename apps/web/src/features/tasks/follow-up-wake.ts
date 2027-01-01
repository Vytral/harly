import "server-only";

import { and, eq, exists, inArray, isNull, sql } from "drizzle-orm";

import { candidates, db, tasks } from "@harly/db";

import type { InboundMessageHandler } from "@/features/candidate-messages/inbound";
import type { NotifyInput } from "@/features/comms/notify";
import { announceTaskDue } from "@/server/events/product-events";

import {
  followUpDaySql,
  OPEN_FOLLOW_UP_STATUSES,
  ownerTodaySql,
} from "./follow-up-sql";

/** How far a sender's clock may lag and still count as answering. */
const CLOCK_SKEW_MS = 15 * 60_000;

/**
 * A reply brings the follow-ups waiting for it due today, once: the same update
 * that wakes one stops it waiting. A message naming an application wakes only
 * that application's; one that names none wakes all of the person's.
 */
export const followUpWakeHandler: InboundMessageHandler = {
  name: "follow-up-wake",
  async afterCommit(message) {
    // Follow-ups this reply made due; the event is written once per task and day.
    const woken = await db
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(
          eq(tasks.workspaceId, message.workspaceId),
          eq(tasks.candidateId, message.candidateId),
          eq(tasks.kind, "follow_up"),
          isNull(tasks.deletedAt),
          inArray(tasks.status, OPEN_FOLLOW_UP_STATUSES),
          sql`${followUpDaySql()} = ${ownerTodaySql(tasks.workspaceId, tasks.ownerId)}`,
        ),
      );
    for (const task of woken) await announceTaskDue(message.workspaceId, task.id);
  },
  async inTransaction(tx, message) {
    if (message.automatic) return;
    const sentBy = message.receivedAt
      ? new Date(message.receivedAt.getTime() + CLOCK_SKEW_MS)
      : null;
    const today = ownerTodaySql(tasks.workspaceId, tasks.ownerId);
    const woken = await tx
      .update(tasks)
      .set({
        dueDate: sql`(${today})::timestamp at time zone 'UTC'`,
        wakeOn: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(tasks.workspaceId, message.workspaceId),
          eq(tasks.candidateId, message.candidateId),
          eq(tasks.kind, "follow_up"),
          eq(tasks.wakeOn, "candidate_reply"),
          isNull(tasks.deletedAt),
          inArray(tasks.status, OPEN_FOLLOW_UP_STATUSES),
          message.applicationId ? eq(tasks.applicationId, message.applicationId) : undefined,
          // Old mail that a sync brings in late answers nothing asked since.
          sentBy ? sql`${tasks.createdAt} <= ${sentBy.toISOString()}::timestamptz` : undefined,
          // One that is already due has nothing to bring forward.
          sql`${followUpDaySql()} > ${today}`,
          exists(
            tx
              .select({ id: candidates.id })
              .from(candidates)
              .where(and(eq(candidates.id, tasks.candidateId), isNull(candidates.deletedAt))),
          ),
        ),
      )
      .returning({
        id: tasks.id,
        title: tasks.title,
        ownerId: tasks.ownerId,
        applicationId: tasks.applicationId,
        dueDate: tasks.dueDate,
      });

    if (woken.length === 0) return;
    // Loaded here: every mail path imports this module, few messages wake anything.
    const { notifyMany } = await import("@/features/comms/notify");

    for (const task of woken) {
      const day = task.dueDate!.toISOString().slice(0, 10);
      const notice: NotifyInput = {
        workspaceId: message.workspaceId,
        actorUserId: null,
        surface: "system",
        event: {
          kind: "team",
          type: "assignment",
          candidateId: message.candidateId,
          applicationId: task.applicationId ?? undefined,
          // Not `ownRecord`: whoever lost access to the person hears nothing.
          recipients: [task.ownerId],
        },
        notificationType: "task.due",
        title: `Follow-up due, the candidate replied: ${task.title}`,
        body: "Their reply is in the conversation.",
        href: `/dashboard/candidates/${message.candidateId}?tab=communication`,
        metadata: {
          taskId: task.id,
          candidateId: message.candidateId,
          applicationId: task.applicationId,
        },
        copy: { key: "followUpReply", values: { title: task.title } },
        // The daily reminder uses the same key, so only one of the two arrives.
        dedupeKey: `task-due:${task.id}:${day}`,
      };
      const { created } = await notifyMany([notice], tx);
      // Already reminded today, then postponed: the reply is still news.
      if (created === 0) {
        await notifyMany([{ ...notice, dedupeKey: `${notice.dedupeKey}:${message.messageId}` }], tx);
      }
    }
  },
};
