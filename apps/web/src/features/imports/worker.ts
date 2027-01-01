import "server-only";

import { announceImportReady } from "@/features/comms/milestones";
import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, lt, lte, notInArray, or, sql } from "drizzle-orm";

import { db, importItems, importRuns, type ImportRun } from "@harly/db";

import { notify } from "@/features/comms/notify";
import { createLogger } from "@/lib/logger";
import { persistDomainEvent, publishPersistedDomainEvents, type PersistedDomainEvent } from "@/server/events/emit";

import { importAccess } from "./access";
import { commitItem, RunBlocked } from "./commit";
import { eraseExpiredCredentials, NO_CREDENTIALS, openCredentials } from "./credentials";
import { importResume } from "./files";
import { countsOf, runItems, stagedItem, stageItems } from "./items";
import { LeaseLost, lockRun } from "./lease";
import { SOURCE_ADAPTERS } from "./sources";
import { createProviderHttp, createRequestLimiter, ProviderError, sleep, type ProviderHttp } from "./sources/http";
import type { Credentials, SourceAdapter, SourcePerson } from "./sources/types";
import { IMPORT_MAX_PEOPLE, WORKING_STATUSES, type ImportSourceKey } from "./types";
import { undoStep } from "./undo";

/**
 * The background half of an import. A tick claims one run at a time with a
 * lease, does bounded work in short transactions and lets go. A provider is
 * only ever called with no transaction and no pooled connection held, so a
 * crash, a restart or a slow source costs at most the lease.
 */

const log = createLogger("imports");

export const LEASE_MS = 5 * 60_000;
const DEFAULT_BUDGET_MS = 22_000;
const COMMIT_BATCH = 25;
const DETAIL_CONCURRENCY = 4;
const MAX_FAILURES = 8;
const MAX_LIST_RESTARTS = 3;
/** Twice what the largest import needs at the smallest page size. */
const MAX_PAGES = 2_000;
const MAX_INLINE_WAIT_MS = 5_000;
const DAY_MS = 24 * 60 * 60_000;

type Cursor = {
  next?: string | null;
  listed?: boolean;
  rows?: number;
  failures?: number;
  restarts?: number;
  /** Short hashes of the cursors and pages of this listing, to notice a loop. */
  seen?: string[];
  pages?: number;
};

const shortHash = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 12);

/** `more`: keep stepping this run. `done`: it has no more work for now. */
type Step = "more" | "done";

type Context = { worker: string; limiters: Map<string, () => Promise<void>> };

const limiters = new Map<string, () => Promise<void>>();

function providerHttp(context: Context, run: ImportRun, adapter: SourceAdapter): ProviderHttp {
  const key = `${run.workspaceId}:${run.source}`;
  let acquire = context.limiters.get(key);
  if (!acquire) context.limiters.set(key, (acquire = createRequestLimiter(adapter.rate)));
  return createProviderHttp(adapter.label, { acquire });
}

const actorOf = (run: ImportRun) => (run.options as { actorId?: string }).actorId ?? run.createdById ?? "";
export const jobOf = (run: ImportRun) => (run.mapping as { jobId?: string }).jobId ?? "";

async function claim(worker: string, runId: string | undefined, seen: string[]): Promise<ImportRun | null> {
  const now = new Date();
  return db.transaction(async (tx) => {
    const [next] = await tx
      .select({ id: importRuns.id })
      .from(importRuns)
      .where(
        and(
          inArray(importRuns.status, [...WORKING_STATUSES]),
          or(isNull(importRuns.lockedAt), lt(importRuns.lockedAt, new Date(now.getTime() - LEASE_MS))),
          or(isNull(importRuns.nextRunAt), lte(importRuns.nextRunAt, now)),
          runId ? eq(importRuns.id, runId) : undefined,
          seen.length ? notInArray(importRuns.id, seen) : undefined,
        ),
      )
      // Least recently worked first, so a big import does not starve the others.
      .orderBy(asc(importRuns.updatedAt))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!next) return null;
    const [run] = await tx
      .update(importRuns)
      .set({ lockedAt: now, lockedBy: worker })
      .where(eq(importRuns.id, next.id))
      .returning();
    return run ?? null;
  });
}

/** Writes to a run this worker still holds, in the state it read it. */
async function update(run: ImportRun, worker: string, values: Partial<typeof importRuns.$inferInsert>) {
  await db
    .update(importRuns)
    .set(values)
    .where(and(eq(importRuns.id, run.id), eq(importRuns.lockedBy, worker), eq(importRuns.status, run.status)));
}

/** Stops until somebody acts. `phase` remembers where to go on from. */
function stop(run: ImportRun, worker: string, status: "paused" | "needs_auth" | "failed", reason: string, erase: boolean) {
  return update(run, worker, {
    status,
    phase: run.status,
    lastError: reason.slice(0, 300),
    nextRunAt: null,
    ...(status === "failed" ? { finishedAt: new Date() } : {}),
    ...(erase ? NO_CREDENTIALS : {}),
  });
}

/** A provider's words may quote the request; the credential never gets stored. */
function redact(message: string, credentials: Credentials | null): string {
  return Object.values(credentials ?? {})
    // As sent, too: Basic authorization carries the key in base64.
    .flatMap((secret) => [secret, Buffer.from(`${secret}:`).toString("base64")])
    .reduce((text, secret) => (secret.length >= 4 ? text.split(secret).join("***") : text), message);
}

async function fetchStep(context: Context, run: ImportRun, adapter: SourceAdapter, credentials: Credentials): Promise<Step> {
  const http = providerHttp(context, run, adapter);
  const cursor = (run.cursor ?? {}) as Cursor;

  if (adapter.detail) {
    const listed = await db
      .select({ id: importItems.id, externalId: importItems.externalId, decision: importItems.decision })
      .from(importItems)
      .where(and(runItems(run), eq(importItems.status, "listed")))
      .orderBy(asc(importItems.createdAt), asc(importItems.externalId))
      .limit(DETAIL_CONCURRENCY);
    if (listed.length > 0) return detailStep(context, run, adapter, credentials, http, listed);
  }

  if (cursor.listed) return finishFetch(context, run);

  const page = await adapter.list(credentials, cursor.next ?? null, http);
  const listedIds = page.ids ?? page.people?.map((person) => person.externalId) ?? [];
  const marks = [
    ...(page.next ? [shortHash(`next:${page.next}`)] : []),
    ...(listedIds.length ? [shortHash(`page:${listedIds.join("\n")}`)] : []),
  ];
  const pages = (cursor.pages ?? 0) + 1;
  if (pages > MAX_PAGES || marks.some((mark) => cursor.seen?.includes(mark))) {
    throw new ProviderError(`${adapter.label} keeps returning the same pages.`);
  }
  let rows = cursor.rows ?? 0;
  await db.transaction(async (tx) => {
    await lockRun(tx, run.id, context.worker, "fetching");
    if (page.people) {
      await stageItems(tx, page.people.map((person) => stagedItem(run, person, (rows += 1) + 1)));
    }
    if (page.ids?.length) {
      await tx
        .insert(importItems)
        .values(
          page.ids.map((externalId) => ({
            workspaceId: run.workspaceId,
            runId: run.id,
            entity: "candidate",
            externalId,
            status: "listed",
            decision: { row: (rows += 1) + 1 },
          })),
        )
        .onConflictDoNothing();
    }
    const [total] = await tx.select({ n: sql<number>`count(*)::int` }).from(importItems).where(runItems(run));
    const tooMany = (total?.n ?? 0) > IMPORT_MAX_PEOPLE;
    const before = run.counts as { unlisted?: number; missing?: string[] };
    const unlisted = Number(before.unlisted ?? 0) + page.unreadable;
    const missing = [...new Set([...(before.missing ?? []), ...(page.missing ?? [])])];
    await tx
      .update(importRuns)
      .set({
        cursor: { ...cursor, next: page.next, listed: !page.next, rows, failures: 0, pages, seen: [...(cursor.seen ?? []), ...marks] },
        counts: { unlisted, ...(missing.length ? { missing } : {}) },
        lockedAt: new Date(),
        ...(tooMany ? { status: "failed", lastError: "too_many_people", finishedAt: new Date(), ...NO_CREDENTIALS } : {}),
      })
      .where(eq(importRuns.id, run.id));
  });
  return "more";
}

async function detailStep(
  context: Context,
  run: ImportRun,
  adapter: SourceAdapter,
  credentials: Credentials,
  http: ProviderHttp,
  listed: { id: string; externalId: string; decision: Record<string, unknown> | null }[],
): Promise<Step> {
  const results = await Promise.allSettled(listed.map((item) => adapter.detail!(credentials, item.externalId, http)));
  let blocked: unknown;
  await db.transaction(async (tx) => {
    await lockRun(tx, run.id, context.worker, "fetching");
    for (const [index, result] of results.entries()) {
      const item = listed[index]!;
      const where = and(eq(importItems.id, item.id), eq(importItems.status, "listed"));
      if (result.status === "fulfilled") {
        const person: SourcePerson = result.value;
        const staged = stagedItem(run, person, Number(item.decision?.row ?? 0));
        await tx
          .update(importItems)
          .set({ status: staged.status, errorCode: staged.errorCode, data: staged.data, candidateEmail: staged.candidateEmail })
          .where(where);
        continue;
      }
      const error: unknown = result.reason;
      if (error instanceof ProviderError && (error.kind === "gone" || error.kind === "fatal")) {
        await tx
          .update(importItems)
          .set(error.kind === "gone" ? { status: "skipped", errorCode: "gone_at_source" } : { status: "failed", errorCode: "source_invalid" })
          .where(where);
      } else {
        blocked = error;
      }
    }
    await tx
      .update(importRuns)
      .set({ lockedAt: new Date(), ...(blocked ? {} : { cursor: { ...(run.cursor as Cursor), failures: 0 } }) })
      .where(eq(importRuns.id, run.id));
  });
  if (blocked) throw blocked;
  return "more";
}

async function finishFetch(context: Context, run: ImportRun): Promise<Step> {
  const options = run.options as { autoStart?: boolean; includeResumes?: boolean };
  let found: number | null = null;
  await db.transaction(async (tx) => {
    const locked = await lockRun(tx, run.id, context.worker, "fetching");
    const counts = await countsOf(locked, tx);
    // Records exist and none could be read: not a success.
    const unreadable = counts.unreadable > 0 && counts.pending + counts.failed + counts.skipped === 0;
    await tx
      .update(importRuns)
      .set(
        unreadable
          ? { status: "failed", lastError: "no_records_read", finishedAt: new Date(), ...NO_CREDENTIALS }
          : {
              status: options.autoStart ? "committing" : "ready",
              ...(options.autoStart ? { startedAt: new Date() } : {}),
              // Only resumes are still read from the source.
              ...(options.includeResumes ? {} : NO_CREDENTIALS),
              lastError: null,
              cursor: null,
            },
      )
      .where(eq(importRuns.id, run.id));
    if (!unreadable && !options.autoStart) found = counts.pending;
  });
  const userId = actorOf(run);
  if (found !== null && userId) {
    await announceImportReady({ workspaceId: run.workspaceId, runId: run.id, userId, found });
  }
  return "more";
}

async function commitStep(context: Context, run: ImportRun, deadline: number): Promise<Step> {
  const pending = await db
    .select({ id: importItems.id })
    .from(importItems)
    .where(and(runItems(run), eq(importItems.status, "pending")))
    .orderBy(asc(importItems.id))
    .limit(COMMIT_BATCH);
  if (pending.length === 0) {
    const counts = await countsOf(run);
    if (counts.filesPending === 0) return finish(context, run);
    await db
      .update(importRuns)
      .set({ status: "files", cursor: null })
      .where(and(eq(importRuns.id, run.id), eq(importRuns.lockedBy, context.worker), eq(importRuns.status, "committing")));
    return "more";
  }
  for (const item of pending) {
    await commitItem({ runId: run.id, worker: context.worker, itemId: item.id, jobId: jobOf(run), actorId: actorOf(run) });
    if (Date.now() >= deadline) break;
  }
  await update(run, context.worker, { lockedAt: new Date(), cursor: null });
  return "more";
}

async function filesStep(context: Context, run: ImportRun, adapter: SourceAdapter, credentials: Credentials): Promise<Step> {
  const [item] = await db
    .select()
    .from(importItems)
    .where(and(runItems(run), sql`${importItems.decision}->>'file' = 'pending'`))
    .orderBy(asc(importItems.id))
    .limit(1);
  if (!item) return finish(context, run);
  await importResume({
    runId: run.id,
    worker: context.worker,
    workspaceId: run.workspaceId,
    item,
    adapter,
    credentials,
    http: providerHttp(context, run, adapter),
  });
  await update(run, context.worker, { lockedAt: new Date(), cursor: { failures: 0 } });
  return "more";
}

async function finish(context: Context, run: ImportRun): Promise<Step> {
  let event: PersistedDomainEvent | undefined;
  let result: Awaited<ReturnType<typeof countsOf>> | undefined;
  await db.transaction(async (tx) => {
    const locked = await lockRun(tx, run.id, context.worker, run.status);
    const counts = await countsOf(locked, tx);
    result = counts;
    await tx
      .update(importRuns)
      .set({
        status: counts.failed + counts.filesFailed > 0 ? "completed_with_errors" : "completed",
        phase: null,
        cursor: null,
        lastError: null,
        finishedAt: new Date(),
        ...NO_CREDENTIALS,
      })
      .where(eq(importRuns.id, run.id));
    event = await persistDomainEvent(tx, {
      name: "import.completed",
      workspaceId: run.workspaceId,
      actorId: actorOf(run) || undefined,
      aggregateType: "import_run",
      aggregateId: run.id,
      payload: {
        runId: run.id,
        source: run.source,
        created: counts.created,
        linked: counts.linked,
        skipped: counts.skipped,
        failed: counts.failed,
        jobIds: [jobOf(run)],
      },
    });
  });
  try {
    await publishPersistedDomainEvents(event ? [event] : []);
    const userId = actorOf(run);
    if (userId && result) {
      await notify({
        workspaceId: run.workspaceId,
        actorUserId: null,
        surface: "system",
        event: { kind: "team", type: "operations", recipients: [userId] },
        notificationType: "import.finished",
        dedupeKey: `import-finished:${run.id}`,
        href: `/dashboard/candidates/import/${run.id}`,
        copy: { key: "importFinished", values: { count: result.created + result.linked, failed: result.failed } },
      });
    }
  } catch (error) {
    log.error({ error, runId: run.id }, "import completion notice failed");
  }
  return "done";
}

async function step(context: Context, run: ImportRun, deadline: number): Promise<Step> {
  if (run.status === "undoing") return undoStep({ run, worker: context.worker, deadline });

  if (!(await importAccess({ workspaceId: run.workspaceId, userId: actorOf(run) }, jobOf(run)))) {
    await stop(run, context.worker, "paused", "permission_lost", true);
    return "done";
  }
  if (run.status === "committing") return commitStep(context, run, deadline);

  const adapter = SOURCE_ADAPTERS[run.source as Exclude<ImportSourceKey, "csv">];
  const credentials = openCredentials(run);
  if (!adapter || !credentials) {
    await stop(run, context.worker, "needs_auth", "credentials_required", true);
    return "done";
  }
  return run.status === "fetching"
    ? fetchStep(context, run, adapter, credentials)
    : filesStep(context, run, adapter, credentials);
}

/** A failed step: wait, restart the listing, or stop. */
async function recover(context: Context, run: ImportRun, error: unknown, deadline: number): Promise<Step> {
  if (error instanceof LeaseLost) return "done";
  if (error instanceof RunBlocked) {
    await stop(run, context.worker, "paused", error.code, false);
    return "done";
  }
  const cursor = (run.cursor ?? {}) as Cursor;
  const provider = error instanceof ProviderError ? error : null;
  const message = provider ? redact(provider.message, openCredentials(run)) : "internal_error";
  if (provider?.kind === "auth") {
    await stop(run, context.worker, "needs_auth", message, true);
    return "done";
  }
  if (provider?.kind === "cursor" && (cursor.restarts ?? 0) < MAX_LIST_RESTARTS) {
    // The records already staged absorb the repeats.
    await update(run, context.worker, { cursor: { ...cursor, next: null, listed: false, seen: [], pages: 0, restarts: (cursor.restarts ?? 0) + 1 } });
    return "more";
  }
  if (provider && provider.kind !== "transient") {
    await stop(run, context.worker, "failed", message, true);
    return "done";
  }
  if (!provider) log.error({ error, runId: run.id }, "import step failed");

  // A source that names the wait is not failing; it is asking.
  const failures = (cursor.failures ?? 0) + (provider?.retryAfterMs === undefined ? 1 : 0);
  if (failures >= MAX_FAILURES) {
    await stop(run, context.worker, "paused", message, false);
    return "done";
  }
  const delay = provider?.retryAfterMs ?? Math.min(15 * 60_000, 1_000 * 2 ** failures);
  await update(run, context.worker, { cursor: { ...cursor, failures }, lockedAt: new Date() });
  if (delay <= MAX_INLINE_WAIT_MS && Date.now() + delay < deadline) {
    await sleep(delay);
    return "more";
  }
  await update(run, context.worker, { nextRunAt: new Date(Date.now() + delay) });
  return "done";
}

async function work(context: Context, claimed: ImportRun, deadline: number) {
  let run: ImportRun | null = claimed;
  while (run) {
    let next: Step;
    try {
      next = await step(context, run, deadline);
    } catch (error) {
      next = await recover(context, run, error, deadline);
    }
    if (next === "done" || Date.now() >= deadline) return;
    // Read again: pause, cancel and "forget" take effect between steps.
    const [fresh]: ImportRun[] = await db
      .select()
      .from(importRuns)
      .where(and(eq(importRuns.id, claimed.id), eq(importRuns.lockedBy, context.worker), inArray(importRuns.status, [...WORKING_STATUSES])));
    run = fresh ?? null;
  }
}

/** Erases what is past its time and gives up on runs nobody came back to. */
export async function housekeepImports(now = new Date()) {
  const expired = await eraseExpiredCredentials(now);
  const abandoned = await db
    .update(importRuns)
    .set({ status: "cancelled", finishedAt: now, lastError: "abandoned", ...NO_CREDENTIALS })
    .where(
      or(
        and(inArray(importRuns.status, ["draft", "ready"]), lt(importRuns.updatedAt, new Date(now.getTime() - DAY_MS))),
        and(inArray(importRuns.status, ["paused", "needs_auth"]), lt(importRuns.updatedAt, new Date(now.getTime() - 30 * DAY_MS))),
      ),
    )
    .returning({ id: importRuns.id });
  // Staged personal data goes a week after the run ends; ids and outcomes stay.
  const ended = db
    .select({ id: importRuns.id })
    .from(importRuns)
    .where(and(isNotNull(importRuns.finishedAt), lt(importRuns.finishedAt, new Date(now.getTime() - 7 * DAY_MS))));
  await db
    .update(importItems)
    .set({ data: null, candidateEmail: null })
    .where(and(inArray(importItems.runId, ended), or(isNotNull(importItems.data), isNotNull(importItems.candidateEmail))));
  return { expired, abandoned: abandoned.length };
}

export async function tickImports(options: { budgetMs?: number; runId?: string } = {}) {
  const deadline = Date.now() + (options.budgetMs ?? DEFAULT_BUDGET_MS);
  const context: Context = { worker: `imports:${randomUUID()}`, limiters };
  const seen: string[] = [];
  // At least one step, however small the budget.
  do {
    const run = await claim(context.worker, options.runId, seen);
    if (!run) break;
    seen.push(run.id);
    try {
      await work(context, run, deadline);
    } finally {
      await db
        .update(importRuns)
        .set({ lockedAt: null, lockedBy: null })
        .where(and(eq(importRuns.id, run.id), eq(importRuns.lockedBy, context.worker)));
    }
  } while (Date.now() < deadline);
  return { runs: seen.length };
}
