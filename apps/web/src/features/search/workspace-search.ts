import "server-only";

import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  notInArray,
  or,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";

import {
  applications,
  candidates,
  db,
  jobStages,
  jobs,
  member as authMembers,
  tasks,
  user as authUsers,
} from "@harly/db";

import { TASK_STATUS_LABELS, type TaskStatus } from "@/features/tasks/shared";
import { getRolePolicy } from "@/features/workspaces/permissions-server";
import { getWorkspaceContext } from "@/features/workspaces/context";

import { candidateFullName, lowerLike, tokensMatch } from "./match";
import { profileMatchFlags, profileMatchSql, searchesProfile } from "./profile-match";
import {
  actorHasPermission,
  candidateScopeSql,
  jobScopeSql,
  taskScopeSql,
  type WorkspaceSearchActor,
} from "./scope";
import {
  clampSearchLimit,
  highlightRanges,
  normalizeSearchQuery,
  type NormalizedSearchQuery,
} from "./query";
import {
  SEARCH_GROUP_PERMISSION,
  emptyWorkspaceSearchResults,
  type SearchGroupKey,
  type SearchHitContext,
  type SearchMatchField,
  type WorkspaceSearchGroup,
  type WorkspaceSearchHit,
  type WorkspaceSearchResults,
} from "./results";

/** Resolve who is searching. Redirects for unauthenticated users, as other pages do. */
export async function resolveSearchActor(): Promise<WorkspaceSearchActor> {
  const context = await getWorkspaceContext();
  const policy = await getRolePolicy(context.organization.id, context.roleKey);
  return {
    workspaceId: context.organization.id,
    userId: context.user.id,
    permissions: policy.permissions,
    scope: policy.scope,
  };
}

// ---------------------------------------------------------------------------
// SQL building blocks. Text is compared through lower(...) so the trigram
// indexes from migration 0155 apply to the same expressions.
// ---------------------------------------------------------------------------

/**
 * Match tier per row, the SQL form of {@link matchRank}: 0 exact, 1 prefix,
 * 2 contains. Ordering by it before recency puts an exact email first.
 */
function rankSql(
  query: NormalizedSearchQuery,
  exact: (SQL | AnyColumn)[],
  prefix: (SQL | AnyColumn)[],
): SQL<number> {
  return sql<number>`case when ${or(
    ...exact.map((expression) => sql`lower(${expression}) = ${query.lower}`),
  )} then 0 when ${or(
    ...prefix.map((expression) => lowerLike(expression, query.prefixPattern)),
  )} then 1 else 2 end`;
}

function seeAllCandidates(query: NormalizedSearchQuery): string {
  return `/dashboard/candidates?q=${encodeURIComponent(query.text)}`;
}

function joinParts(parts: (string | null | undefined)[]): string | null {
  const present = parts.filter((part): part is string => Boolean(part));
  return present.length > 0 ? present.join(" • ") : null;
}

// ---------------------------------------------------------------------------
// One query per group. Each applies the group's workspace filter, the actor's
// scope, and fetches `limit + 1` rows so `hasMore` is exact.
// ---------------------------------------------------------------------------

async function searchJobRows(
  actor: WorkspaceSearchActor,
  query: NormalizedSearchQuery,
  fetchLimit: number,
) {
  return db
    .select({
      id: jobs.id,
      title: jobs.title,
      department: jobs.department,
      location: jobs.location,
    })
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, actor.workspaceId),
        isNull(jobs.deletedAt),
        jobScopeSql(actor),
        or(
          tokensMatch(jobs.title, query),
          lowerLike(jobs.department, query.containsPattern),
          lowerLike(jobs.location, query.containsPattern),
          lowerLike(jobs.sector, query.containsPattern),
        ),
      ),
    )
    .orderBy(
      asc(rankSql(query, [jobs.title], [jobs.title])),
      desc(jobs.createdAt),
      desc(jobs.id),
    )
    .limit(fetchLimit);
}

const candidateColumns = {
  id: candidates.id,
  firstName: candidates.firstName,
  lastName: candidates.lastName,
  email: candidates.email,
  headline: candidates.headline,
  location: candidates.location,
  phone: candidates.phone,
  avatarUrl: candidates.avatarUrl,
};

/** Who the actor may find at all, whatever text is being matched. */
function findableCandidates(actor: WorkspaceSearchActor) {
  return and(
    eq(candidates.workspaceId, actor.workspaceId),
    isNull(candidates.deletedAt),
    isNull(candidates.anonymizedAt),
    candidateScopeSql(actor, candidates.id),
  );
}

/**
 * Name and contact matches first. Only when they leave room (and the caller asks
 * for it) are tags, notes, skills and employers read, so the common search costs
 * what it did and a name never ranks below a mention of it.
 */
async function searchCandidateRows(
  actor: WorkspaceSearchActor,
  query: NormalizedSearchQuery,
  fetchLimit: number,
  profile: boolean,
) {
  const direct = await db
    .select(candidateColumns)
    .from(candidates)
    .where(
      and(
        findableCandidates(actor),
        or(
          tokensMatch(candidateFullName, query),
          lowerLike(candidates.email, query.containsPattern),
          lowerLike(candidates.headline, query.containsPattern),
          lowerLike(candidates.location, query.containsPattern),
          lowerLike(candidates.phone, query.containsPattern),
        ),
      ),
    )
    .orderBy(
      asc(rankSql(query, [candidates.email], [candidateFullName, candidates.email])),
      desc(candidates.createdAt),
      desc(candidates.id),
    )
    .limit(fetchLimit);

  const rows = direct.map((row) => ({ ...row, matched: directMatches(row, query) }));
  if (!profile || rows.length >= fetchLimit || !searchesProfile(query)) return rows;

  const deeper = await db
    .select({ ...candidateColumns, ...profileMatchFlags(actor, query) })
    .from(candidates)
    .where(
      and(
        findableCandidates(actor),
        profileMatchSql(actor, query),
        direct.length > 0 ? notInArray(candidates.id, direct.map((row) => row.id)) : undefined,
      ),
    )
    .orderBy(desc(candidates.createdAt), desc(candidates.id))
    .limit(fetchLimit - rows.length);

  return [
    ...rows,
    ...deeper.map(({ tag, note, profile: skills, ...row }) => ({
      ...row,
      matched: [tag && "tag", note && "note", skills && "profile"].filter(Boolean) as SearchMatchField[],
    })),
  ];
}

/** The contact fields that explain a match the name does not. */
function directMatches(
  row: { firstName: string; lastName: string; email: string; phone: string | null; headline: string | null; location: string | null },
  query: NormalizedSearchQuery,
): SearchMatchField[] {
  const name = `${row.firstName} ${row.lastName}`.toLowerCase();
  if (query.tokens.every((token) => name.includes(token))) return [];
  return (["email", "phone", "headline", "location"] as const).filter((field) =>
    row[field]?.toLowerCase().includes(query.lower),
  );
}

/** The latest application of each candidate among the jobs the actor may see. */
async function latestApplications(
  actor: WorkspaceSearchActor,
  candidateIds: readonly string[],
): Promise<Map<string, SearchHitContext>> {
  if (candidateIds.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([applications.candidateId], {
      candidateId: applications.candidateId,
      status: applications.status,
      jobTitle: jobs.title,
      appliedAt: applications.appliedAt,
      rejectedAt: applications.rejectedAt,
    })
    .from(applications)
    .innerJoin(
      jobs,
      and(eq(jobs.id, applications.jobId), eq(jobs.workspaceId, actor.workspaceId), isNull(jobs.deletedAt)),
    )
    .where(
      and(
        eq(applications.workspaceId, actor.workspaceId),
        inArray(applications.candidateId, [...candidateIds]),
        jobScopeSql(actor),
      ),
    )
    .orderBy(applications.candidateId, desc(applications.appliedAt), desc(applications.id));
  return new Map(
    rows.map((row) => [
      row.candidateId,
      {
        status: row.status,
        jobTitle: row.jobTitle,
        at: ((row.status === "rejected" && row.rejectedAt) || row.appliedAt).toISOString(),
      },
    ]),
  );
}

async function searchApplicationRows(
  actor: WorkspaceSearchActor,
  query: NormalizedSearchQuery,
  fetchLimit: number,
) {
  return db
    .select({
      applicationId: applications.id,
      candidateId: candidates.id,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      email: candidates.email,
      avatarUrl: candidates.avatarUrl,
      jobTitle: jobs.title,
      stageName: jobStages.name,
    })
    .from(applications)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, applications.candidateId),
        eq(candidates.workspaceId, actor.workspaceId),
        isNull(candidates.deletedAt),
        isNull(candidates.anonymizedAt),
      ),
    )
    .innerJoin(
      jobs,
      and(
        eq(jobs.id, applications.jobId),
        eq(jobs.workspaceId, actor.workspaceId),
        isNull(jobs.deletedAt),
      ),
    )
    .innerJoin(jobStages, eq(jobStages.id, applications.currentStageId))
    .where(
      and(
        eq(applications.workspaceId, actor.workspaceId),
        jobScopeSql(actor),
        or(
          tokensMatch(candidateFullName, query),
          lowerLike(candidates.email, query.containsPattern),
          tokensMatch(jobs.title, query),
        ),
      ),
    )
    .orderBy(
      asc(
        rankSql(query, [candidates.email], [candidateFullName, jobs.title]),
      ),
      desc(applications.appliedAt),
      desc(applications.id),
    )
    .limit(fetchLimit);
}

async function searchTaskRows(
  actor: WorkspaceSearchActor,
  query: NormalizedSearchQuery,
  fetchLimit: number,
) {
  return db
    .select({
      id: tasks.id,
      title: tasks.title,
      status: tasks.status,
    })
    .from(tasks)
    .where(
      and(
        eq(tasks.workspaceId, actor.workspaceId),
        isNull(tasks.deletedAt),
        taskScopeSql(actor),
        tokensMatch(tasks.title, query),
      ),
    )
    .orderBy(
      asc(rankSql(query, [tasks.title], [tasks.title])),
      desc(tasks.createdAt),
      desc(tasks.id),
    )
    .limit(fetchLimit);
}

async function searchPeopleRows(
  actor: WorkspaceSearchActor,
  query: NormalizedSearchQuery,
  fetchLimit: number,
) {
  // Members are visible to anyone with members:read, so no scope applies. The
  // email is used for matching only and is never returned.
  return db
    .select({
      id: authUsers.id,
      name: authUsers.name,
      jobTitle: authUsers.jobTitle,
      image: authUsers.image,
    })
    .from(authMembers)
    .innerJoin(authUsers, eq(authUsers.id, authMembers.userId))
    .where(
      and(
        eq(authMembers.organizationId, actor.workspaceId),
        eq(authMembers.status, "active"),
        or(
          tokensMatch(authUsers.name, query),
          lowerLike(authUsers.email, query.containsPattern),
        ),
      ),
    )
    .orderBy(
      asc(rankSql(query, [authUsers.email], [authUsers.name, authUsers.email])),
      desc(authMembers.createdAt),
      desc(authMembers.id),
    )
    .limit(fetchLimit);
}

function buildGroup(
  rows: readonly WorkspaceSearchHit[],
  limit: number,
  seeAllHref: string,
): WorkspaceSearchGroup {
  // Rows were fetched with `limit + 1`, so one extra row means more matches.
  return {
    hits: rows.slice(0, limit),
    hasMore: rows.length > limit,
    seeAllHref,
  };
}

/**
 * Run the grouped palette search for an actor. Pure of request state, so the
 * integration tests call it with an explicit actor. Groups the actor lacks
 * permission for are not queried at all.
 */
export async function searchWorkspaceForActor(
  actor: WorkspaceSearchActor,
  rawQuery: string,
  options: {
    limitPerGroup?: number;
    /** Translated task status for the palette. Defaults to the English label. */
    taskStatusLabel?: (status: string) => string;
    /** Also match tags, notes, skills and employers, and describe each person. */
    profile?: boolean;
  } = {},
): Promise<WorkspaceSearchResults> {
  const query = normalizeSearchQuery(rawQuery);
  if (!query) return emptyWorkspaceSearchResults("");
  const taskStatusLabel =
    options.taskStatusLabel ??
    ((status: string) => TASK_STATUS_LABELS[status as TaskStatus] ?? status);

  const limit = clampSearchLimit(options.limitPerGroup);
  const fetchLimit = limit + 1;
  const want = (group: SearchGroupKey) =>
    actorHasPermission(actor, SEARCH_GROUP_PERMISSION[group]);

  const [jobRows, candidateRows, applicationRows, taskRows, personRows] =
    await Promise.all([
      want("jobs") ? searchJobRows(actor, query, fetchLimit) : undefined,
      want("candidates")
        ? searchCandidateRows(actor, query, fetchLimit, Boolean(options.profile))
        : undefined,
      want("applications")
        ? searchApplicationRows(actor, query, fetchLimit)
        : undefined,
      want("tasks") ? searchTaskRows(actor, query, fetchLimit) : undefined,
      want("people") ? searchPeopleRows(actor, query, fetchLimit) : undefined,
    ]);

  const groups: WorkspaceSearchResults["groups"] = {};

  if (jobRows) {
    const hits = jobRows.map<WorkspaceSearchHit>((job) => ({
      group: "jobs",
      id: job.id,
      primary: job.title,
      secondary: joinParts([job.department, job.location]),
      href: `/dashboard/jobs/${job.id}`,
      avatarUrl: null,
      highlight: highlightRanges(job.title, query.tokens),
    }));
    groups.jobs = buildGroup(hits, limit, "/dashboard/jobs");
  }

  if (candidateRows) {
    const context = options.profile
      ? await latestApplications(actor, candidateRows.slice(0, limit).map((row) => row.id))
      : null;
    const hits = candidateRows.map<WorkspaceSearchHit>((candidate) => {
      const name = `${candidate.firstName} ${candidate.lastName}`;
      return {
        group: "candidates",
        id: candidate.id,
        primary: name,
        secondary: candidate.headline ?? candidate.email,
        href: `/dashboard/candidates/${candidate.id}`,
        avatarUrl: candidate.avatarUrl,
        highlight: highlightRanges(name, query.tokens),
        candidateId: candidate.id,
        ...(context ? { matched: candidate.matched, context: context.get(candidate.id) ?? null } : {}),
      };
    });
    groups.candidates = buildGroup(hits, limit, seeAllCandidates(query));
  }

  if (applicationRows) {
    const hits = applicationRows.map<WorkspaceSearchHit>((row) => {
      const name = `${row.firstName} ${row.lastName}`;
      return {
        group: "applications",
        id: row.applicationId,
        primary: name,
        secondary: joinParts([row.jobTitle, row.stageName]),
        href: `/dashboard/candidates/${row.candidateId}`,
        avatarUrl: row.avatarUrl,
        highlight: highlightRanges(name, query.tokens),
        candidateId: row.candidateId,
      };
    });
    groups.applications = buildGroup(hits, limit, seeAllCandidates(query));
  }

  if (taskRows) {
    const hits = taskRows.map<WorkspaceSearchHit>((task) => ({
      group: "tasks",
      id: task.id,
      primary: task.title,
      secondary: taskStatusLabel(task.status),
      href: "/dashboard/tasks",
      avatarUrl: null,
      highlight: highlightRanges(task.title, query.tokens),
    }));
    groups.tasks = buildGroup(hits, limit, "/dashboard/tasks");
  }

  if (personRows) {
    const hits = personRows.map<WorkspaceSearchHit>((person) => ({
      group: "people",
      id: person.id,
      primary: person.name,
      secondary: person.jobTitle,
      href: "/settings/members",
      avatarUrl: person.image,
      highlight: highlightRanges(person.name, query.tokens),
    }));
    groups.people = buildGroup(hits, limit, "/settings/members");
  }

  return {
    query: query.text,
    groups,
    allResultsHref: want("candidates") ? seeAllCandidates(query) : null,
  };
}

/** A saved palette result, identified the way the search identifies it. */
export type RecentRef = { group: SearchGroupKey; id: string };

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Of the saved recents, the ones the actor may still open right now. Each group
 * uses the predicates of its search query, so a recent disappears as soon as the
 * viewer loses the permission, the scope, or the record itself. Ids that cannot
 * exist (malformed uuids for uuid groups) are dropped rather than sent to Postgres.
 */
export async function visibleRecentRefsForActor(
  actor: WorkspaceSearchActor,
  refs: readonly RecentRef[],
): Promise<RecentRef[]> {
  const idsByGroup = new Map<SearchGroupKey, string[]>();
  for (const ref of refs) {
    if (!actorHasPermission(actor, SEARCH_GROUP_PERMISSION[ref.group])) continue;
    if (ref.group !== "people" && !UUID_PATTERN.test(ref.id)) continue;
    idsByGroup.set(ref.group, [...(idsByGroup.get(ref.group) ?? []), ref.id]);
  }

  const visible = new Set<string>();
  await Promise.all(
    [...idsByGroup].map(async ([group, ids]) => {
      for (const id of await visibleIdsInGroup(actor, group, ids)) {
        visible.add(recentKey(group, id));
      }
    }),
  );
  return refs.filter((ref) => visible.has(recentKey(ref.group, ref.id)));
}

/** Group names contain no colon, so `group:id` is unambiguous. */
function recentKey(group: SearchGroupKey, id: string): string {
  return `${group}:${id}`;
}

async function visibleIdsInGroup(
  actor: WorkspaceSearchActor,
  group: SearchGroupKey,
  ids: readonly string[],
): Promise<string[]> {
  const workspaceId = actor.workspaceId;
  switch (group) {
    case "jobs":
      return (
        await db
          .select({ id: jobs.id })
          .from(jobs)
          .where(
            and(
              eq(jobs.workspaceId, workspaceId),
              isNull(jobs.deletedAt),
              jobScopeSql(actor),
              inArray(jobs.id, [...ids]),
            ),
          )
      ).map((row) => row.id);
    case "candidates":
      return (
        await db
          .select({ id: candidates.id })
          .from(candidates)
          .where(
            and(
              eq(candidates.workspaceId, workspaceId),
              isNull(candidates.deletedAt),
              isNull(candidates.anonymizedAt),
              candidateScopeSql(actor, candidates.id),
              inArray(candidates.id, [...ids]),
            ),
          )
      ).map((row) => row.id);
    case "applications":
      return (
        await db
          .select({ id: applications.id })
          .from(applications)
          .innerJoin(
            candidates,
            and(
              eq(candidates.id, applications.candidateId),
              eq(candidates.workspaceId, workspaceId),
              isNull(candidates.deletedAt),
              isNull(candidates.anonymizedAt),
            ),
          )
          .innerJoin(
            jobs,
            and(
              eq(jobs.id, applications.jobId),
              eq(jobs.workspaceId, workspaceId),
              isNull(jobs.deletedAt),
            ),
          )
          .where(
            and(
              eq(applications.workspaceId, workspaceId),
              jobScopeSql(actor),
              inArray(applications.id, [...ids]),
            ),
          )
      ).map((row) => row.id);
    case "tasks":
      return (
        await db
          .select({ id: tasks.id })
          .from(tasks)
          .where(
            and(
              eq(tasks.workspaceId, workspaceId),
              isNull(tasks.deletedAt),
              taskScopeSql(actor),
              inArray(tasks.id, [...ids]),
            ),
          )
      ).map((row) => row.id);
    case "people":
      return (
        await db
          .select({ id: authUsers.id })
          .from(authMembers)
          .innerJoin(authUsers, eq(authUsers.id, authMembers.userId))
          .where(
            and(
              eq(authMembers.organizationId, workspaceId),
              eq(authMembers.status, "active"),
              inArray(authUsers.id, [...ids]),
            ),
          )
      ).map((row) => row.id);
  }
}
