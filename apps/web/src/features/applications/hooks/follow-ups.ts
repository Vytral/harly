import "server-only";

import { and, eq, inArray, isNotNull, isNull, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { tasks } from "@harly/db";

import { OPEN_FOLLOW_UP_STATUSES } from "@/features/tasks/follow-up-sql";

import type { ApplicationHook } from "./types";

/**
 * Rejecting, hiring or withdrawing cancels the application's open follow-ups,
 * and reactivating (also how a decision is undone) brings those back. A
 * canceled follow-up with a completion time is one that was closed this way.
 */
export const followUpHook: ApplicationHook = {
  name: "follow-ups",
  transitioned: {
    async inTransaction(tx, context) {
      if (!context.statusChanged) return;
      const ofApplication = and(
        eq(tasks.workspaceId, context.workspaceId),
        eq(tasks.applicationId, context.application.id),
        eq(tasks.kind, "follow_up"),
        isNull(tasks.deletedAt),
      );
      if (context.previousStatus === "active") {
        await tx
          .update(tasks)
          .set({ status: "canceled", completedAt: context.occurredAt, updatedAt: context.occurredAt })
          .where(and(ofApplication, inArray(tasks.status, OPEN_FOLLOW_UP_STATUSES)));
      } else if (context.status === "active") {
        const other = alias(tasks, "open_follow_up");
        await tx
          .update(tasks)
          .set({ status: "pending", completedAt: null, updatedAt: context.occurredAt })
          .where(
            and(
              ofApplication,
              eq(tasks.status, "canceled"),
              isNotNull(tasks.completedAt),
              // One set meanwhile wins: there is only one per owner.
              notExists(
                tx
                  .select({ one: sql`1` })
                  .from(other)
                  .where(
                    and(
                      eq(other.applicationId, context.application.id),
                      eq(other.ownerId, tasks.ownerId),
                      eq(other.kind, "follow_up"),
                      isNull(other.deletedAt),
                      inArray(other.status, OPEN_FOLLOW_UP_STATUSES),
                    ),
                  ),
              ),
            ),
          );
      }
    },
  },
};
