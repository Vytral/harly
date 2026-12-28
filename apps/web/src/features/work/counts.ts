import "server-only";

import { sql } from "drizzle-orm";

import { db } from "@harly/db";
import { keepAlive } from "@harly/db/background";

import { countFeedback } from "@/features/feedback/data";
import { feedbackViews, FEEDBACK_PATH } from "@/features/feedback/shared";
import { countCandidates } from "@/features/filters/candidate-page";
import { countMyInterviewsToday } from "@/features/interviews/my-today";
import { countJobsToApprove } from "@/features/jobs/approval-queue";
import { countWaitingThreads } from "@/features/mailbox/data";
import { countOffersToApprove, countOffersWithRequests } from "@/features/offers/inbox";
import { localDateKey } from "@/features/reports/window";
import { countReviewQueue } from "@/features/review/queue";
import { REVIEW_QUEUE_HREF } from "@/features/review/rules";
import { actorHasPermission, type WorkspaceSearchActor } from "@/features/search/scope";
import { countTasks } from "@/features/tasks/paged";
import { parseTaskFilters } from "@/features/tasks/url-filters";
import { createLogger } from "@/lib/logger";

import { personTimeZone } from "./time-zone";

/**
 * "For you today": what needs this person, one number per kind of work. Every
 * number is counted by the query that builds the page its link opens, and none
 * loads rows to count them.
 */

export const WORK_KINDS = [
  "review",
  "replies",
  "followUps",
  "interviews",
  "feedbackOwed",
  "feedbackAsked",
  "stalled",
  "offerApprovals",
  "offerRequests",
  "jobApprovals",
  "tasks",
] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

export type WorkRow = { kind: WorkKind; count: number; capped: boolean; href: string };

const log = createLogger("home-work");

export type Work = {
  /** False when this role has none of these kinds of work. */
  available: boolean;
  /** Only rows with something in them. */
  rows: WorkRow[];
  /** Counts that failed or took too long; their rows are left out. */
  failed: WorkKind[];
};

/** A count past this is left out rather than holding the page. */
export const WORK_COUNT_TIMEOUT_MS = 2_000;

type Database = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Count = { value: number; capped?: boolean };
type Source = { href: string; count: (database: Database) => Promise<Count> };

const TASKS_HREF = (kind: "task" | "follow_up") =>
  `/dashboard/tasks?owner=me&kind=${kind}&due=overdue,today`;
const STALLED_HREF = "/dashboard/candidates?mine=1&stalled=1";

/** The rows this role has, each with the page it opens. */
function sources(actor: WorkspaceSearchActor, timeZone: string, now: Date): Partial<Record<WorkKind, Source>> {
  const has = (permission: Parameters<typeof actorHasPermission>[1]) => actorHasPermission(actor, permission);
  const today = localDateKey(now, timeZone);
  const views = feedbackViews(actor.permissions);
  const of = async (value: Promise<number>): Promise<Count> => ({ value: await value });
  const tasksDue = (kind: "task" | "follow_up"): Source => {
    const href = TASKS_HREF(kind);
    // The filter is read from the link itself, so they cannot disagree.
    const filter = parseTaskFilters(new URLSearchParams(href.split("?")[1]));
    return { href, count: (database) => of(countTasks(actor, filter, today, database)) };
  };
  return {
    ...(has("candidates:view") && {
      review: { href: REVIEW_QUEUE_HREF, count: (database) => of(countReviewQueue(actor, database)) },
      replies: {
        href: "/dashboard/inbox?filter=waiting-for-me",
        count: (database) => of(countWaitingThreads(actor, database)),
      },
      stalled: { href: STALLED_HREF, count: (database) => countCandidates(actor, { mine: true, stalled: true }, database) },
    }),
    ...((has("interviews:manage") || has("interviews:feedback")) && {
      interviews: {
        href: "/dashboard/calendars?tab=today",
        count: (database) => of(countMyInterviewsToday(actor, { timeZone, now }, database)),
      },
    }),
    ...(views.includes("owed") && {
      feedbackOwed: { href: `${FEEDBACK_PATH}?view=owed`, count: (database) => of(countFeedback(actor, "owed", database)) },
    }),
    ...(views.includes("asked") && {
      feedbackAsked: { href: `${FEEDBACK_PATH}?view=asked`, count: (database) => of(countFeedback(actor, "asked", database)) },
    }),
    ...(has("tasks:read") && { followUps: tasksDue("follow_up"), tasks: tasksDue("task") }),
    ...(has("offers:approve") && {
      offerApprovals: { href: "/dashboard/offers?view=approve", count: (database) => of(countOffersToApprove(actor, database)) },
    }),
    ...(has("offers:manage") && {
      offerRequests: { href: "/dashboard/offers?view=requests", count: (database) => of(countOffersWithRequests(actor, database)) },
    }),
    ...(has("jobs:approve") && has("jobs:view") && {
      jobApprovals: { href: "/dashboard/jobs?view=approval", count: (database) => of(countJobsToApprove(actor, database)) },
    }),
  };
}

/** Runs one count, giving up (and cancelling the statement) past the timeout. */
async function bounded(source: Source, timeoutMs: number): Promise<Count> {
  let timer: NodeJS.Timeout | undefined;
  const query = db.transaction(async (tx) => {
    await tx.execute(sql.raw(`set local statement_timeout = ${Math.max(1, Math.floor(timeoutMs))}`));
    // These are small reads: compiling them costs more than running them.
    await tx.execute(sql`set local jit = off`);
    return source.count(tx);
  });
  // Waiting for a connection is not covered by the statement timeout.
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Count timed out")), timeoutMs);
  });
  try {
    return await Promise.race([query, deadline]);
  } finally {
    clearTimeout(timer);
    keepAlive(query.catch(() => {}), "home work count");
  }
}

/** Of the pool's connections (10 unless configured), what one visit may hold. */
export const WORK_CONNECTIONS = 3;

/** Every count, a few at a time, so one person's Home does not make others wait. */
async function countAll(wanted: Source[], timeoutMs: number): Promise<PromiseSettledResult<Count>[]> {
  const results = new Array<PromiseSettledResult<Count>>(wanted.length);
  const giveUpAt = performance.now() + 2 * timeoutMs;
  let next = 0;
  const lane = async () => {
    while (next < wanted.length) {
      const index = next++;
      const left = giveUpAt - performance.now();
      const count = left > 0 ? bounded(wanted[index]!, Math.min(timeoutMs, left)) : Promise.reject(new Error("Counts timed out"));
      [results[index]] = (await Promise.allSettled([count])) as [PromiseSettledResult<Count>];
    }
  };
  await Promise.all(Array.from({ length: WORK_CONNECTIONS }, lane));
  return results;
}

export async function getWork(
  actor: WorkspaceSearchActor,
  { now = new Date(), timeoutMs = WORK_COUNT_TIMEOUT_MS }: { now?: Date; timeoutMs?: number } = {},
): Promise<Work> {
  const available = sources(actor, await personTimeZone(actor.workspaceId, actor.userId), now);
  const kinds = WORK_KINDS.filter((kind) => available[kind]);
  const results = await countAll(kinds.map((kind) => available[kind]!), timeoutMs);
  const work: Work = { available: kinds.length > 0, rows: [], failed: [] };
  results.forEach((result, index) => {
    const kind = kinds[index]!;
    if (result.status === "rejected") {
      log.warn({ err: result.reason, kind }, "A home page count failed");
      work.failed.push(kind);
    } else if (result.value.value > 0) {
      work.rows.push({
        kind,
        count: result.value.value,
        capped: result.value.capped === true,
        href: available[kind]!.href,
      });
    }
  });
  return work;
}
