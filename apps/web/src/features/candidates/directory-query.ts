import "server-only";

import {
  and,
  asc,
  desc,
  eq,
  exists,
  isNotNull,
  isNull,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import {
  applications,
  candidateTags,
  candidates,
  db,
  jobStages,
  jobs,
} from "@harly/db";

import { myApplicationSql } from "@/features/applications/mine";
import { overSlaSql } from "@/features/pipeline/sla-sql";
import { candidateFullName, lowerLike, tokensMatch } from "@/features/search/match";
import { normalizeSearchQuery } from "@/features/search/query";
import {
  candidateScopeSql,
  jobScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";

/**
 * One definition of "which candidates does the directory list, and which of
 * their applications does a row stand for". `listCandidateDirectory` and the
 * candidate page's previous / next (`queue-neighbors`) both build from it, so
 * the list and the pager can never disagree.
 *
 * A candidate can have several applications. Job, stage, status and source
 * filters are about applications, so a candidate matches when ANY of their
 * applications satisfies all of them together (a role plus a stage means
 * "in that stage of that role"). The row then stands for the latest such
 * application; without application filters it is simply the latest one.
 */

export type DirectoryQueryFilters = {
  query?: string;
  department?: string;
  role?: string;
  stage?: string;
  status?: "active" | "hired" | "rejected" | "withdrawn";
  source?: string;
  tag?: string;
  /** Only applications owned by the actor ("My candidates"). */
  mine?: boolean;
  /** Only active applications past their stage's SLA ("No movement"). */
  overSla?: boolean;
  sort?: "recent" | "oldest" | "modified" | "name";
};

/** Filters that narrow which application a row stands for. */
export function hasApplicationFilters(filters: DirectoryQueryFilters): boolean {
  return Boolean(
    filters.department ||
      filters.role ||
      filters.stage ||
      filters.status ||
      filters.source ||
      filters.mine ||
      filters.overSla,
  );
}

/** Predicates over `applications`, `jobs` and `jobStages` for the application filters. */
export function applicationFilterPredicates(
  filters: DirectoryQueryFilters,
): SQL[] {
  const predicates: SQL[] = [];
  if (filters.department) predicates.push(eq(jobs.department, filters.department));
  if (filters.role) predicates.push(eq(jobs.title, filters.role));
  if (filters.stage) predicates.push(eq(jobStages.name, filters.stage));
  if (filters.status) predicates.push(eq(applications.status, filters.status));
  if (filters.source) predicates.push(eq(applications.source, filters.source));
  if (filters.overSla) predicates.push(overSlaSql());
  return predicates;
}

/**
 * Applications a row can stand for: inside the actor's scope and narrowed by the
 * application filters. Expects `applications`, `jobs` (live) and `jobStages`
 * to be joined.
 */
export function directoryApplicationWhere(
  actor: WorkspaceSearchActor,
  filters: DirectoryQueryFilters,
): SQL | undefined {
  return and(
    eq(applications.workspaceId, actor.workspaceId),
    jobScopeSql(actor),
    filters.mine
      ? myApplicationSql({ workspaceId: actor.workspaceId, userId: actor.userId })
      : undefined,
    ...applicationFilterPredicates(filters),
  );
}

/** One row per candidate: their latest application that passes the filters. */
export function latestMatchingApplication(
  actor: WorkspaceSearchActor,
  filters: DirectoryQueryFilters,
  name: string,
) {
  return db
    .selectDistinctOn([applications.candidateId], {
      id: applications.id,
      candidateId: applications.candidateId,
      jobId: applications.jobId,
      jobTitle: jobs.title,
      jobDepartment: jobs.department,
      stageName: jobStages.name,
      status: applications.status,
      source: applications.source,
      appliedAt: applications.appliedAt,
      ownerId: applications.ownerId,
      overSla: sql<boolean>`${overSlaSql()}`.as("over_sla"),
    })
    .from(applications)
    .innerJoin(
      jobs,
      and(
        eq(jobs.id, applications.jobId),
        eq(jobs.workspaceId, actor.workspaceId),
        isNull(jobs.deletedAt),
      ),
    )
    .leftJoin(
      jobStages,
      and(
        eq(jobStages.id, applications.currentStageId),
        eq(jobStages.workspaceId, actor.workspaceId),
      ),
    )
    .where(directoryApplicationWhere(actor, filters))
    .orderBy(
      asc(applications.candidateId),
      desc(applications.appliedAt),
      desc(applications.id),
    )
    .as(name);
}

export type LatestMatchingApplication = ReturnType<typeof latestMatchingApplication>;

/**
 * Free-text predicate for a candidate, using the same token matcher as the
 * global search: "Ada Lovelace" and "Lovelace Ada" both find Ada Lovelace.
 * Also matches contact fields and the title or department of any of the
 * candidate's applications.
 */
function textPredicate(actor: WorkspaceSearchActor, rawQuery: string): SQL | undefined {
  const query = normalizeSearchQuery(rawQuery, { minLength: 1 });
  if (!query) return undefined;
  const jobText = db
    .select({ id: applications.id })
    .from(applications)
    .innerJoin(
      jobs,
      and(
        eq(jobs.id, applications.jobId),
        eq(jobs.workspaceId, actor.workspaceId),
        isNull(jobs.deletedAt),
      ),
    )
    .where(
      and(
        eq(applications.workspaceId, actor.workspaceId),
        eq(applications.candidateId, candidates.id),
        jobScopeSql(actor),
        or(
          lowerLike(jobs.title, query.containsPattern),
          lowerLike(jobs.department, query.containsPattern),
        ),
      ),
    );
  return or(
    tokensMatch(candidateFullName, query),
    lowerLike(candidates.email, query.containsPattern),
    lowerLike(candidates.phone, query.containsPattern),
    lowerLike(candidates.headline, query.containsPattern),
    lowerLike(candidates.location, query.containsPattern),
    exists(jobText),
  );
}

/** Predicates over `candidates` (and the `latest` application) for the directory. */
export function directoryPredicates(
  actor: WorkspaceSearchActor,
  filters: DirectoryQueryFilters,
  latest: LatestMatchingApplication,
): SQL[] {
  const predicates: (SQL | undefined)[] = [
    eq(candidates.workspaceId, actor.workspaceId),
    isNull(candidates.deletedAt),
    // A restricted actor only sees candidates with an application in scope.
    candidateScopeSql(actor, candidates.id),
  ];
  if (filters.query?.trim()) predicates.push(textPredicate(actor, filters.query));
  // With application filters a candidate needs at least one matching application.
  if (hasApplicationFilters(filters)) predicates.push(isNotNull(latest.id));
  if (filters.tag) {
    predicates.push(
      exists(
        db
          .select({ id: candidateTags.id })
          .from(candidateTags)
          .where(
            and(
              eq(candidateTags.workspaceId, actor.workspaceId),
              eq(candidateTags.candidateId, candidates.id),
              eq(candidateTags.label, filters.tag),
            ),
          ),
      ),
    );
  }
  return predicates.filter((predicate): predicate is SQL => Boolean(predicate));
}

/** ORDER BY terms, with the tie-breaks that make paging and the pager stable. */
export function directoryOrder(
  sort: DirectoryQueryFilters["sort"],
  latest: LatestMatchingApplication,
): SQL[] {
  switch (sort) {
    case "name":
      return [
        sql`${candidates.lastName} asc`,
        sql`${candidates.firstName} asc`,
        sql`${candidates.id} asc`,
      ];
    case "oldest":
      return [sql`${latest.appliedAt} asc`, sql`${candidates.id} asc`];
    case "modified":
      return [sql`${candidates.updatedAt} desc`, sql`${candidates.id} desc`];
    default:
      return [
        sql`greatest(${candidates.updatedAt}, coalesce(${latest.appliedAt}, ${candidates.updatedAt})) desc`,
        sql`${candidates.id} desc`,
      ];
  }
}
