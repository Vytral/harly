import "server-only";

import { domainEventOutbox, type db } from "@harly/db";
import { and, asc, inArray, sql, type Column, type SQL } from "drizzle-orm";

/**
 * Taking work from the event log so that an event which keeps failing cannot
 * stop the others: it waits longer after every failure, events that have not
 * failed go first, and each workspace takes its turn.
 */

const RETRY_AFTER = "; retry after ";
const FIRST_DELAY_MS = 60_000;
const LONGEST_DELAY_MS = 60 * 60_000;

/** The error to store after `attempts` failures. It carries when to try again. */
export function failureNote(message: string, attempts: number, now = new Date()): string {
  const delay = Math.min(FIRST_DELAY_MS * 2 ** Math.min(attempts - 1, 16), LONGEST_DELAY_MS);
  return `${message}${RETRY_AFTER}${new Date(now.getTime() + delay).toISOString()}`;
}

export async function dueEvents(
  database: typeof db,
  input: { where: SQL | undefined; attempts: Column; error: Column; batchSize: number },
) {
  const due = sql`coalesce(substring(${input.error} from '; retry after ([0-9TZ:.-]+)$'), '') <= ${new Date().toISOString()}`;
  const pick = async (tries: SQL, limit: number) => {
    const ranked = database
      .select({
        id: domainEventOutbox.id,
        createdAt: domainEventOutbox.createdAt,
        turn: sql<number>`row_number() over (partition by ${domainEventOutbox.workspaceId} order by ${domainEventOutbox.createdAt}, ${domainEventOutbox.id})`.as("turn"),
      })
      .from(domainEventOutbox)
      .where(and(input.where, tries, due))
      .as("ranked");
    const rows = await database
      .select({ id: ranked.id })
      .from(ranked)
      .orderBy(asc(ranked.turn), asc(ranked.createdAt), asc(ranked.id))
      .limit(limit);
    return rows.map((row) => row.id);
  };

  // A quarter of a full batch is kept for retries, so new events never crowd them out.
  const retries = await pick(sql`${input.attempts} > 0`, input.batchSize);
  const kept = Math.min(retries.length, Math.ceil(input.batchSize / 4));
  const fresh = await pick(sql`${input.attempts} = 0`, input.batchSize - kept);
  const ids = [...fresh, ...retries.slice(0, input.batchSize - fresh.length)];
  if (ids.length === 0) return [];
  return database
    .select()
    .from(domainEventOutbox)
    .where(inArray(domainEventOutbox.id, ids))
    .orderBy(asc(domainEventOutbox.createdAt), asc(domainEventOutbox.id));
}
