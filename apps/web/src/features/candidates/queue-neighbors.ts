import "server-only";

import { and, asc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";

import {
  applications,
  candidates,
  db,
  jobs,
  jobStages,
} from "@harly/db";
import { getTranslations } from "@/i18n/server";
import {
  actorHasPermission,
  jobScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";
import { getReviewQueue } from "@/features/review/queue";
import { parseCandidateFilter, type CandidateFilter } from "@/features/filters/candidate-filter";
import { candidateOrdering, latestMatchingApplication } from "@/features/filters/candidate-page";
import { candidateFilterSql } from "@/features/filters/candidate-sql";
import { myApplicationSql } from "@/features/applications/mine";
import { overSlaSql } from "@/features/pipeline/sla-sql";
import { candidateFullName, lowerLike, tokensMatch } from "@/features/search/match";
import { normalizeSearchQuery } from "@/features/search/query";
import {
  candidateHref,
  originBackLabel,
  originHref,
  originLabel,
  type CandidateNavigation,
  type CandidateOrigin,
  type DirectoryOriginFilters,
} from "@/features/candidates/origin";
import { locateInQueue, type QueueEntry, type QueuePosition } from "@/features/candidates/queue-position";

/**
 * Previous / next for the candidate page, following the list it was opened
 * from. Every query is bounded: the database ranks the (scoped, filtered) list
 * with a window function and returns only the current row and its two
 * neighbours, so no list is loaded into memory and no per-row permission
 * checks run. Scope is the same SQL the directory, the pipeline and the review
 * queue apply (`jobScopeSql` / `candidateScopeSql`).
 */

type RankedRow = { candidateId: string; applicationId: string | null; name: string; rn: number; total: number };

/**
 * Reads the current row's rank, then the rows either side of it, from a
 * ranked subquery. When the current candidate is not in the list, returns the
 * head of the list as "next".
 */
async function neighboursFromRanked(
  ranked: ReturnType<typeof rankedPipeline>,
  match: SQL,
): Promise<QueuePosition> {
  const [current] = await db
    .select({ rn: ranked.rn, total: ranked.total })
    .from(ranked)
    .where(match)
    .orderBy(asc(ranked.rn))
    .limit(1);

  const rn = current ? Number(current.rn) : null;
  const wanted = rn === null ? [1] : [rn - 1, rn + 1].filter((value) => value > 0);
  const rows = (await db
    .select({
      candidateId: ranked.candidateId,
      applicationId: ranked.applicationId,
      name: ranked.name,
      rn: ranked.rn,
      total: ranked.total,
    })
    .from(ranked)
    .where(
      sql`${ranked.rn} in (${sql.join(
        wanted.map((value) => sql`${value}`),
        sql`, `,
      )})`,
    )) as RankedRow[];

  const toEntry = (row: RankedRow | undefined): QueueEntry | null =>
    row ? { candidateId: row.candidateId, applicationId: row.applicationId, name: row.name } : null;
  const byRank = new Map(rows.map((row) => [Number(row.rn), row]));
  const total = current ? Number(current.total) : Number(rows[0]?.total ?? 0);

  if (rn === null) {
    return { position: null, total, prev: null, next: toEntry(byRank.get(1)) };
  }
  return {
    position: rn,
    total,
    prev: toEntry(byRank.get(rn - 1)),
    next: toEntry(byRank.get(rn + 1)),
  };
}

// ── Candidate directory ───────────────────────────────────────────────────────

/**
 * The directory list, ranked. Built from the same filter SQL and order as the
 * list itself (`features/filters`), so the pager follows the list.
 */
async function rankedDirectory(actor: WorkspaceSearchActor, filter: CandidateFilter) {
  const ordering = await candidateOrdering(actor, filter);
  const order = sql.join(ordering.order, sql`, `);
  const query = db
    .select({
      candidateId: sql<string>`${candidates.id}`.as("nav_candidate_id"),
      name: sql<string>`${candidates.firstName} || ' ' || ${candidates.lastName}`.as("nav_name"),
      rn: sql<number>`row_number() over (order by ${order})`.as("nav_rn"),
      total: sql<number>`count(*) over ()`.as("nav_total"),
    })
    .from(candidates)
    .$dynamic();
  if (ordering.latest) {
    query.leftJoin(ordering.latest, eq(ordering.latest.candidateId, candidates.id));
  }
  // Wrapped: a query builder returned from an async function would be awaited.
  return { ranked: query.where(and(...candidateFilterSql(actor, filter))).as("nav_directory") };
}

export async function getDirectoryNeighbours(
  actor: WorkspaceSearchActor,
  origin: DirectoryOriginFilters,
  candidateId: string,
): Promise<QueuePosition> {
  if (!actorHasPermission(actor, "candidates:view")) {
    return { position: null, total: 0, prev: null, next: null };
  }
  const filter = parseCandidateFilter(origin);
  const { ranked } = await rankedDirectory(actor, filter);
  const [current] = await db
    .select({ rn: ranked.rn, total: ranked.total })
    .from(ranked)
    .where(eq(ranked.candidateId, candidateId))
    .limit(1);
  const rn = current ? Number(current.rn) : null;
  const rows = await db
    .select({ candidateId: ranked.candidateId, name: ranked.name, rn: ranked.rn, total: ranked.total })
    .from(ranked)
    .where(inArray(ranked.rn, rn === null ? [1] : [rn - 1, rn + 1]));

  // Each neighbour's link stands for the same application its list row does.
  const ids = rows.map((row) => row.candidateId);
  const applicationOf = new Map<string, string>();
  if (ids.length > 0) {
    const latest = latestMatchingApplication(actor, filter, "nav_latest_application", ids);
    for (const row of await db.select({ candidateId: latest.candidateId, id: latest.id }).from(latest)) {
      applicationOf.set(row.candidateId, row.id);
    }
  }
  const byRank = new Map(
    rows.map((row) => [
      Number(row.rn),
      {
        candidateId: row.candidateId,
        applicationId: applicationOf.get(row.candidateId) ?? null,
        name: row.name,
      },
    ]),
  );
  return {
    position: rn,
    total: current ? Number(current.total) : Number(rows[0]?.total ?? 0),
    prev: rn === null ? null : (byRank.get(rn - 1) ?? null),
    next: byRank.get(rn === null ? 1 : rn + 1) ?? null,
  };
}

// ── Pipeline (one job) ───────────────────────────────────────────────────────

/**
 * Mirrors the pipeline page: the job's applications (job inside the actor's
 * scope), filtered like PipelineList (stage tab, search over name, email and
 * source) and in its order: pipeline order, newest application first. The
 * board reads column by column, so `view=board` ranks by stage order first.
 */
function rankedPipeline(
  actor: WorkspaceSearchActor,
  origin: Extract<CandidateOrigin, { kind: "pipeline" }>,
) {
  const workspaceId = actor.workspaceId;
  const predicates: (SQL | undefined)[] = [
    eq(applications.workspaceId, workspaceId),
    eq(applications.jobId, origin.jobId),
    isNull(candidates.deletedAt),
  ];
  if (origin.stage) predicates.push(eq(applications.currentStageId, origin.stage));
  if (origin.status) predicates.push(eq(applications.status, origin.status));
  if (origin.mine) {
    predicates.push(myApplicationSql({ workspaceId, userId: actor.userId }));
  }
  if (origin.stalled) predicates.push(overSlaSql());
  const query = normalizeSearchQuery(origin.q, { minLength: 1 });
  if (query) {
    predicates.push(
      or(
        tokensMatch(candidateFullName, query),
        lowerLike(candidates.email, query.containsPattern),
        lowerLike(applications.source, query.containsPattern),
      ),
    );
  }
  const order =
    origin.view === "board"
      ? sql`${jobStages.order} asc nulls last, ${applications.pipelineOrder} asc, ${applications.appliedAt} desc, ${applications.id} asc`
      : sql`${applications.pipelineOrder} asc, ${applications.appliedAt} desc, ${applications.id} asc`;

  return db
    .select({
      candidateId: sql<string>`${candidates.id}`.as("nav_candidate_id"),
      applicationId: sql<string | null>`${applications.id}`.as("nav_application_id"),
      name: sql<string>`${candidates.firstName} || ' ' || ${candidates.lastName}`.as("nav_name"),
      rn: sql<number>`row_number() over (order by ${order})`.as("nav_rn"),
      total: sql<number>`count(*) over ()`.as("nav_total"),
    })
    .from(applications)
    .innerJoin(
      candidates,
      and(eq(candidates.workspaceId, workspaceId), eq(candidates.id, applications.candidateId)),
    )
    .innerJoin(
      jobs,
      and(
        eq(jobs.workspaceId, workspaceId),
        eq(jobs.id, applications.jobId),
        isNull(jobs.deletedAt),
        jobScopeSql(actor),
      ),
    )
    .leftJoin(
      jobStages,
      and(
        eq(jobStages.workspaceId, workspaceId),
        eq(jobStages.id, applications.currentStageId),
        isNull(jobStages.archivedAt),
      ),
    )
    .where(and(...predicates))
    .as("nav_pipeline");
}

export async function getPipelineNeighbours(
  actor: WorkspaceSearchActor,
  origin: Extract<CandidateOrigin, { kind: "pipeline" }>,
  current: { candidateId: string; applicationId: string | null },
): Promise<QueuePosition> {
  if (!actorHasPermission(actor, "candidates:view")) {
    return { position: null, total: 0, prev: null, next: null };
  }
  const ranked = rankedPipeline(actor, origin);
  const match = current.applicationId
    ? and(eq(ranked.applicationId, current.applicationId), eq(ranked.candidateId, current.candidateId))!
    : eq(ranked.candidateId, current.candidateId);
  return neighboursFromRanked(ranked, match);
}

// ── Review queue ────────────────────────────────────────────────────────────

/**
 * The review queue is `getReviewQueue` itself (one query over review-stage
 * applications, the same source Home counts), so position and count always
 * match what Home and the queue page show.
 */
export async function getReviewNeighbours(
  actor: WorkspaceSearchActor,
  current: { candidateId: string; applicationId: string | null },
): Promise<QueuePosition> {
  const queue = await getReviewQueue(actor);
  const entries: QueueEntry[] = queue.items.map((item) => ({
    candidateId: item.candidateId,
    applicationId: item.applicationId,
    name: item.name,
  }));
  const located = locateInQueue(entries, current);
  return { ...located, total: queue.total };
}

// ── Candidate page navigation ──────────────────────────────────────────────

export type NavigationLink = { href: string; name: string; candidateId: string; applicationId: string | null };

export type CandidatePageNavigation = {
  origin: CandidateOrigin;
  /** The application the origin row stood for, when it is visible here. */
  applicationId: string | null;
  label: string;
  position: number | null;
  total: number;
  prev: NavigationLink | null;
  next: NavigationLink | null;
  backHref: string;
  backLabel: string;
  /** Review queue only: after the last decision, go here. */
  doneHref: string | null;
};

export async function getCandidatePageNavigation(
  actor: WorkspaceSearchActor,
  navigation: CandidateNavigation,
  candidateId: string,
): Promise<CandidatePageNavigation> {
  const { origin, applicationId } = navigation;
  const current = { candidateId, applicationId };
  const tOrigin = await getTranslations("labels.candidates.origin");
  const translateOrigin = (key: string) => tOrigin(key as never);
  const located =
    origin.kind === "review"
      ? await getReviewNeighbours(actor, current)
      : origin.kind === "pipeline"
        ? await getPipelineNeighbours(actor, origin, current)
        : await getDirectoryNeighbours(actor, origin.filters, candidateId);

  // Directory rows stand for candidates, so their links carry no application.
  const link = (entry: QueueEntry | null): NavigationLink | null =>
    entry
      ? {
          href: candidateHref(
            entry.candidateId,
            origin,
            origin.kind === "candidates" ? null : entry.applicationId,
          ),
          name: entry.name,
          candidateId: entry.candidateId,
          applicationId: entry.applicationId,
        }
      : null;

  return {
    origin,
    applicationId,
    label: originLabel(origin, translateOrigin),
    position: located.position,
    total: located.total,
    prev: link(located.prev),
    next: link(located.next),
    backHref: originHref(origin),
    backLabel: originBackLabel(origin, translateOrigin),
    doneHref: origin.kind === "review" ? "/dashboard/candidates?queue=review&done=1" : null,
  };
}
