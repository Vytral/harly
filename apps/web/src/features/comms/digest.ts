import "server-only";

import { and, eq, gte, inArray, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";

import { db, teamEmailQueue } from "@harly/db";

import { enqueueEmailOutbox } from "@/lib/email/outbox-processor";
import { createLogger } from "@/lib/logger";

import { quietEndsAt } from "./schedule";
import { loadSchedules } from "./schedules";

const log = createLogger("team-digests");

const DAY_MS = 24 * 3_600_000;
/** Catch-up rule: what is this far past due is dropped, not sent. */
const MAX_OVERDUE_MS = 7 * DAY_MS;
const KEEP_MS = 30 * DAY_MS;
const MEMBERS_PER_PAGE = 200;
const CLEANUP_LIMIT = 10_000;
const CHUNK = 10_000;

export type FlushResult = {
  /** Outbox rows created, for the caller to deliver. */
  outboxIds: string[];
  items: number;
  dropped: number;
};

/**
 * Turn what is due into one email per member. Claiming the rows and queueing the
 * email share a transaction, so a crash leaves either unclaimed rows or a
 * durable outbox row, and two runs never claim the same row. Nothing is sent
 * here, and nothing is read about the records: that happens at delivery.
 */
export async function flushTeamEmails(
  options: { now?: Date; deadlineAt?: number; database?: typeof db } = {},
): Promise<FlushResult> {
  const { now = new Date(), deadlineAt, database = db } = options;
  const result: FlushResult = { outboxIds: [], items: 0, dropped: await cleanUp(now, database) };
  // Bounded below too: cleaning up is capped per run.
  const oldest = new Date(now.getTime() - MAX_OVERDUE_MS);
  const due = and(gte(teamEmailQueue.dueAt, oldest), lte(teamEmailQueue.dueAt, now));

  // Members already tried this run, so one with every row locked elsewhere ends the loop.
  const seen = new Set<string>();
  for (;;) {
    const page = await database
      .select({ workspaceId: teamEmailQueue.workspaceId, userId: teamEmailQueue.userId })
      .from(teamEmailQueue)
      .where(and(isNull(teamEmailQueue.outboxId), due))
      .groupBy(teamEmailQueue.workspaceId, teamEmailQueue.userId)
      .orderBy(sql`min(${teamEmailQueue.dueAt})`)
      .limit(MEMBERS_PER_PAGE);
    const fresh = page.filter((row) => !seen.has(`${row.workspaceId}:${row.userId}`));
    if (fresh.length === 0) return result;
    for (const { workspaceId, userId } of fresh) {
      if (deadlineAt !== undefined && Date.now() >= deadlineAt) return result;
      seen.add(`${workspaceId}:${userId}`);
      try {
        await flushMember({ workspaceId, userId, now, dueNow: due!, database, result });
      } catch (error) {
        log.error({ err: error, workspaceId }, "team digest flush failed for a member");
      }
    }
  }
}

async function flushMember(input: {
  workspaceId: string;
  userId: string;
  now: Date;
  dueNow: SQL;
  database: typeof db;
  result: FlushResult;
}) {
  const { workspaceId, userId, now, dueNow, database, result } = input;
  // Read before the transaction: it must not take a second connection.
  const schedule = (await loadSchedules(workspaceId, [userId], database)).get(userId);
  const quietUntil = schedule ? quietEndsAt(now, schedule) : null;
  const theirs = and(
    eq(teamEmailQueue.workspaceId, workspaceId),
    eq(teamEmailQueue.userId, userId),
    isNull(teamEmailQueue.outboxId),
  );

  const claimed = await database.transaction(async (tx) => {
    // Quiet hours may have been set, or the scheduler may be late.
    if (quietUntil) {
      await tx
        .update(teamEmailQueue)
        .set({ dueAt: quietUntil })
        .where(and(theirs, dueNow));
      return null;
    }
    const due = await tx
      .select({ id: teamEmailQueue.id, jobId: teamEmailQueue.jobId, mode: teamEmailQueue.mode })
      .from(teamEmailQueue)
      .where(and(theirs, dueNow))
      .for("update", { skipLocked: true });
    if (due.length === 0) return null;

    // A batch is opened by its first item and takes everything about that job since.
    const batched = due.filter((row) => row.mode === "batch");
    const jobIds = [...new Set(batched.flatMap((row) => row.jobId ?? []))];
    const jobless = batched.some((row) => !row.jobId);
    const siblings = batched.length
      ? await tx
          .select({ id: teamEmailQueue.id })
          .from(teamEmailQueue)
          .where(
            and(
              theirs,
              eq(teamEmailQueue.mode, "batch"),
              or(
                jobIds.length ? inArray(teamEmailQueue.jobId, jobIds) : undefined,
                jobless ? isNull(teamEmailQueue.jobId) : undefined,
              ),
            ),
          )
          .for("update", { skipLocked: true })
      : [];
    const ids = [...new Set([...due, ...siblings].map((row) => row.id))];
    const first = ids.reduce((min, id) => Math.min(min, id));
    const outboxId = await enqueueEmailOutbox(
      workspaceId,
      "team.digest",
      { userId },
      `team-digest:${userId}:${first}`,
      undefined,
      tx as unknown as typeof db,
    );
    // In chunks: one member can have more rows than a query takes parameters.
    for (let i = 0; i < ids.length; i += CHUNK) {
      await tx
        .update(teamEmailQueue)
        .set({ outboxId })
        .where(inArray(teamEmailQueue.id, ids.slice(i, i + CHUNK)));
    }
    return { outboxId, items: ids.length };
  });
  if (!claimed) return;
  result.outboxIds.push(claimed.outboxId);
  result.items += claimed.items;
}

/** Drops what is too old to send and forgets what was sent long ago. */
async function cleanUp(now: Date, database: typeof db): Promise<number> {
  const stale = database
    .select({ id: teamEmailQueue.id })
    .from(teamEmailQueue)
    .where(
      and(
        isNull(teamEmailQueue.outboxId),
        lt(teamEmailQueue.dueAt, new Date(now.getTime() - MAX_OVERDUE_MS)),
      ),
    )
    .limit(CLEANUP_LIMIT);
  const dropped = await database
    .delete(teamEmailQueue)
    .where(inArray(teamEmailQueue.id, stale))
    .returning({ id: teamEmailQueue.id });
  if (dropped.length > 0) {
    log.warn({ dropped: dropped.length }, "team email too old to send was dropped");
  }
  await database.delete(teamEmailQueue).where(
    inArray(
      teamEmailQueue.id,
      database
        .select({ id: teamEmailQueue.id })
        .from(teamEmailQueue)
        .where(
          and(
            sql`${teamEmailQueue.outboxId} is not null`,
            lt(teamEmailQueue.dueAt, new Date(now.getTime() - KEEP_MS)),
          ),
        )
        .limit(CLEANUP_LIMIT),
    ),
  );
  return dropped.length;
}
