import "server-only";

import { inArray } from "drizzle-orm";

import { applications, db, teamEmailQueue } from "@harly/db";

import type { CommsDatabase } from "./decide";
import { kindForType, NOTIFICATION_KINDS } from "./kinds";
import { deliverableAt, nextDigestAt, type DeliverySchedule } from "./schedule";

const BATCH_MS = 60 * 60_000;
/** A mention read in the app within this is not worth an email. */
const MENTION_GRACE_MS = 5 * 60_000;

export type QueueMode = "batch" | "digest" | "deferred";

/** What a queued email is about: ids and enum values, never text. */
export type TeamSubject = {
  /** A `notifications.type`. */
  type: string;
  candidateId?: string | null;
  applicationId?: string | null;
  jobId?: string | null;
  params?: Record<string, string | null>;
};

export type QueueItem = TeamSubject & {
  workspaceId: string;
  userId: string;
  mode: QueueMode;
  schedule: DeliverySchedule;
  /** One per recipient and occurrence. */
  dedupeKey: string;
};

function dueAt(item: QueueItem, now: Date): Date {
  if (item.mode === "digest") return nextDigestAt(now, item.schedule);
  const wait =
    item.mode === "batch" ? BATCH_MS : item.type === "note.mentioned" ? MENTION_GRACE_MS : 0;
  return deliverableAt(new Date(now.getTime() + wait), item.schedule);
}

/** Queue for the flush job. Repeating an item queues nothing twice. */
export async function queueTeamItems(
  items: readonly QueueItem[],
  database: CommsDatabase = db,
  now: Date = new Date(),
): Promise<void> {
  if (items.length === 0) return;
  const writer = database as typeof db;
  const applicationIds = [...new Set(items.flatMap((item) => item.applicationId ?? []))];
  // The candidate and job travel with the row, so erasure and access checks find it.
  const rows = applicationIds.length
    ? await writer
        .select({
          id: applications.id,
          workspaceId: applications.workspaceId,
          candidateId: applications.candidateId,
          jobId: applications.jobId,
        })
        .from(applications)
        .where(inArray(applications.id, applicationIds))
    : [];
  const byId = new Map(rows.map((row) => [`${row.workspaceId}:${row.id}`, row]));
  await writer
    .insert(teamEmailQueue)
    .values(
      items.map((item) => {
        const application = byId.get(`${item.workspaceId}:${item.applicationId}`);
        return {
          workspaceId: item.workspaceId,
          userId: item.userId,
          category: NOTIFICATION_KINDS[kindForType(item.type) ?? "application.progress"].category,
          type: item.type,
          jobId: application?.jobId ?? item.jobId ?? null,
          candidateId: application?.candidateId ?? item.candidateId ?? null,
          applicationId: application?.id ?? null,
          params: Object.fromEntries(
            Object.entries(item.params ?? {}).filter(([, value]) => Boolean(value)),
          ) as Record<string, string>,
          mode: item.mode,
          dueAt: dueAt(item, now),
          dedupeKey: item.dedupeKey,
        };
      }),
    )
    .onConflictDoNothing({
      target: [teamEmailQueue.workspaceId, teamEmailQueue.userId, teamEmailQueue.dedupeKey],
    });
}
