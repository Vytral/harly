import "server-only";

import { sql } from "drizzle-orm";

import { db } from "@harly/db";

import { CANDIDATE_EMAIL_KINDS, outboxSubjects } from "@/lib/email/outbox-subject";

/**
 * Links email queued before 0.7.0 to its candidate, so the communications log
 * finds it. It walks the outbox by primary key in short transactions, so any
 * run can stop anywhere, and two runners never do the same batch.
 *
 * Its whole state is one row of `rate_limit_buckets`: the key carries the
 * cursor, `reset_at` when the first run started and `updated_at` the last one.
 */

const PREFIX = "comms-log-link:";
const DONE = "done";
const START = "00000000-0000-0000-0000-000000000000";
/**
 * A silence this long may have been a rollback to a release that queues email
 * without saying whom it is about, so the walk starts over.
 */
const STALE_AFTER_MS = 10 * 60_000;
const BATCH = 500;
const MAX_BATCHES = 20;

type State = { key: string; since: string; updated: string };
type Executor = Pick<typeof db, "execute">;

async function readState(database: Executor): Promise<State | undefined> {
  // The range lets the primary key serve the lookup. Its bounds differ in a
  // letter because some collations ignore punctuation when comparing.
  const [state] = (await database.execute(sql`
    select key, reset_at as since, updated_at as updated from rate_limit_buckets
    where key >= ${"comms-log-link"} and key < ${"comms-log-linl"} and key like ${`${PREFIX}%`}
    limit 1`)) as unknown as State[];
  return state;
}

/** Whether older email is still being linked, and since when everything is. */
export async function communicationLogCoverage(): Promise<{ linking: boolean; since: Date | null }> {
  const state = await readState(db);
  return {
    linking: state?.key !== `${PREFIX}${DONE}`,
    since: state ? new Date(state.since) : null,
  };
}

export async function linkOutboxBacklog({
  batch = BATCH,
  maxBatches = MAX_BATCHES,
  now = new Date(),
}: { batch?: number; maxBatches?: number; now?: Date } = {}): Promise<number> {
  let linked = 0;
  for (let run = 0; run < maxBatches; run += 1) {
    const step = await db.transaction(async (tx) => {
      const [lock] = (await tx.execute(
        sql`select pg_try_advisory_xact_lock(hashtext(${PREFIX})) as taken`,
      )) as unknown as { taken: boolean }[];
      if (!lock?.taken) return null;

      let state = await readState(tx);
      const at = now.toISOString();
      if (!state) {
        state = { key: `${PREFIX}${START}`, since: at, updated: at };
        await tx.execute(sql`
          insert into rate_limit_buckets (key, count, reset_at, updated_at)
          values (${state.key}, 0, ${at}, ${at})`);
      }
      const stale = now.getTime() - new Date(state.updated).getTime() > STALE_AFTER_MS;
      const cursor = stale ? START : state.key.slice(PREFIX.length);
      const move = (next: string) => tx.execute(sql`
        update rate_limit_buckets set key = ${`${PREFIX}${next}`}, updated_at = ${at}
        where key = ${state.key}`);
      if (cursor === DONE) {
        await move(DONE);
        return null;
      }

      const rows = (await tx.execute(sql`
        select id, workspace_id as "workspaceId", kind, payload, dedupe_key as "dedupeKey",
          candidate_id as "candidateId"
        from email_outbox where id > ${cursor}::uuid order by id limit ${batch}`)) as unknown as Array<{
        id: string;
        workspaceId: string;
        kind: string;
        payload: unknown;
        dedupeKey: string;
        candidateId: string | null;
      }>;
      const pending = rows.filter((row) => !row.candidateId && CANDIDATE_EMAIL_KINDS.includes(row.kind));
      const subjects = await outboxSubjects(pending, tx, { lock: true });
      const found = pending.flatMap((row, index) => {
        const subject = subjects[index];
        return subject ? [sql`(${row.id}::uuid, ${subject.candidateId}::uuid, ${subject.applicationId}::uuid)`] : [];
      });
      if (found.length > 0) {
        // updated_at stays: the portal reads it to tell when an email was cancelled.
        await tx.execute(sql`
          update email_outbox o set candidate_id = v.candidate_id, application_id = v.application_id
          from (values ${sql.join(found, sql`, `)}) as v(id, candidate_id, application_id)
          where o.id = v.id and o.candidate_id is null`);
      }
      const done = rows.length < batch;
      await move(done ? DONE : rows.at(-1)!.id);
      return { linked: found.length, done };
    });
    if (!step) break;
    linked += step.linked;
    if (step.done) break;
  }
  return linked;
}
