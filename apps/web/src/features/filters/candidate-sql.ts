import "server-only";

import { shownSourceSql } from "@/features/applications/imported";
import {
  and,
  eq,
  exists,
  gte,
  inArray,
  isNull,
  lt,
  or,
  sql,
  type SQL,
  not,
} from "drizzle-orm";

import {
  applications,
  candidateMessages,
  candidateReferrals,
  candidateTags,
  candidates,
  db,
  jobStages,
  jobs,
  mailMessages,
  poolEntries,
  tasks,
} from "@harly/db";
import { effectiveStageKindSql } from "@harly/db/stage-kind";

import { myApplicationSql } from "@/features/applications/mine";
import {
  hasApplicationFilters,
  type CandidateFilter,
} from "@/features/filters/candidate-filter";
import {
  candidateFilterFields,
  type CandidateFilterField,
} from "@/features/filters/field-registry";
import { overSlaSql, stageEnteredAtSql } from "@/features/pipeline/sla-sql";
import { followUpDaySql, ownerTodaySql, quietFollowUpSql } from "@/features/tasks/follow-up-sql";
import { candidateFullName, lowerLike, tokensMatch } from "@/features/search/match";
import { profileMatchSql, searchesProfile } from "@/features/search/profile-match";
import { normalizeSearchQuery } from "@/features/search/query";
import {
  actorHasPermission,
  candidateScopeSql,
  isUnrestrictedScope,
  jobScopeSql,
  poolEntryScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";

/**
 * The SQL of a candidate filter. The directory, its CSV export, the MCP
 * directory, the previous / next pager and any selection of ids are all built
 * here, so they cannot disagree about who is in a list.
 *
 * A candidate can have several applications. Application filters (job, stage,
 * status, owner...) must all hold on ONE of them; the row stands for the latest
 * such application.
 */

const followUpOpen = sql`${tasks.status} in ('pending', 'in_progress') and ${tasks.deletedAt} is null and ${tasks.kind} = 'follow_up'`;

function followUpSql(actor: WorkspaceSearchActor, value: NonNullable<CandidateFilter["followUp"]>): SQL {
  // Who may not read tasks learns nothing about them, not even their absence.
  if (!actorHasPermission(actor, "tasks:read")) return sql`false`;
  const open = sql`select 1 from ${tasks} where ${tasks.workspaceId} = ${actor.workspaceId} and ${tasks.applicationId} = ${applications.id} and ${followUpOpen}`;
  if (value === "due") {
    return sql`exists (${open} and ${followUpDaySql()} <= ${ownerTodaySql(tasks.workspaceId, tasks.ownerId)})`;
  }
  return value === "set" ? sql`exists (${open})` : sql`not exists (${open})`;
}

function ownerSql(actor: WorkspaceSearchActor, values: string[]): SQL {
  const ids = values.filter((value) => value !== "none").map((value) => (value === "me" ? actor.userId : value));
  return or(
    values.includes("none") ? isNull(applications.ownerId) : undefined,
    ids.length > 0 ? inArray(applications.ownerId, ids) : undefined,
  )!;
}

function fieldPredicates(
  actor: WorkspaceSearchActor,
  filter: CandidateFilter,
  on: CandidateFilterField["on"],
  registry: readonly CandidateFilterField[],
): (SQL | undefined)[] {
  return registry
    .filter((field) => field.on === on && filter.custom?.[field.key]?.length)
    .map((field) => field.where(filter.custom![field.key]!, actor));
}

/**
 * Predicates one application must satisfy, scope first. Expects `applications`,
 * `jobs` (live) and `jobStages` (the current stage) to be joined.
 */
export function applicationWhere(
  actor: WorkspaceSearchActor,
  filter: CandidateFilter,
  registry: readonly CandidateFilterField[] = candidateFilterFields,
): SQL {
  return and(
    eq(applications.workspaceId, actor.workspaceId),
    jobScopeSql(actor),
    filter.mine
      ? myApplicationSql({ workspaceId: actor.workspaceId, userId: actor.userId })
      : undefined,
    filter.dept?.length ? inArray(jobs.department, filter.dept) : undefined,
    filter.role?.length ? inArray(jobs.title, filter.role) : undefined,
    filter.job?.length ? inArray(applications.jobId, filter.job) : undefined,
    filter.stageKind?.length
      ? inArray(effectiveStageKindSql(jobStages), filter.stageKind)
      : undefined,
    filter.stage?.length ? inArray(jobStages.name, filter.stage) : undefined,
    filter.status?.length ? inArray(applications.status, filter.status) : undefined,
    filter.owner?.length ? ownerSql(actor, filter.owner) : undefined,
    filter.source?.length ? inArray(shownSourceSql(), filter.source) : undefined,
    filter.reason?.length ? inArray(applications.rejectionReasonCode, filter.reason) : undefined,
    filter.appliedFrom
      ? gte(applications.appliedAt, new Date(`${filter.appliedFrom}T00:00:00Z`))
      : undefined,
    filter.appliedTo
      ? lt(applications.appliedAt, new Date(Date.parse(`${filter.appliedTo}T00:00:00Z`) + 86_400_000))
      : undefined,
    filter.stageDaysOver !== undefined
      ? sql`(${applications.status} = 'active' and ${stageEnteredAtSql()} <= now() - make_interval(days => ${filter.stageDaysOver}))`
      : undefined,
    filter.followUp ? followUpSql(actor, filter.followUp) : undefined,
    filter.stalled ? and(overSlaSql(), not(quietFollowUpSql(actor.workspaceId))) : undefined,
    ...fieldPredicates(actor, filter, "application", registry),
  )!;
}

/** `applications` joined to its live job and current stage. */
export function applicationJoins(actor: WorkspaceSearchActor) {
  return {
    jobs: and(
      eq(jobs.id, applications.jobId),
      eq(jobs.workspaceId, actor.workspaceId),
      isNull(jobs.deletedAt),
    )!,
    jobStages: and(
      eq(jobStages.id, applications.currentStageId),
      eq(jobStages.workspaceId, actor.workspaceId),
    )!,
  };
}

/**
 * Name, contact fields, the title or department of an application's job, and
 * what the global search also reads: tags, notes, skills and employers.
 */
function textSql(actor: WorkspaceSearchActor, raw: string): SQL | undefined {
  const query = normalizeSearchQuery(raw, { minLength: 1 });
  if (!query) return undefined;
  // Not correlated, so the database resolves the job text once, not per person.
  const byJob = db
    .select({ id: applications.candidateId })
    .from(applications)
    .innerJoin(jobs, applicationJoins(actor).jobs)
    .where(
      and(
        eq(applications.workspaceId, actor.workspaceId),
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
    inArray(candidates.id, byJob),
    searchesProfile(query) ? profileMatchSql(actor, query) : undefined,
  );
}

function tagSql(actor: WorkspaceSearchActor, labels: string[], mode: "any" | "all"): SQL {
  const tagged = (wanted: string[]) =>
    exists(
      db
        .select({ id: candidateTags.id })
        .from(candidateTags)
        .where(
          and(
            eq(candidateTags.workspaceId, actor.workspaceId),
            eq(candidateTags.candidateId, candidates.id),
            inArray(candidateTags.label, wanted),
          ),
        ),
    );
  return mode === "all" ? and(...labels.map((label) => tagged([label])))! : tagged(labels);
}

function skillSql(skills: string[]): SQL {
  const wanted = sql.join(skills.map((skill) => sql`${skill.toLowerCase()}`), sql`, `);
  return sql`exists (select 1 from jsonb_array_elements_text(case when jsonb_typeof(${candidates.skills}) = 'array' then ${candidates.skills} else '[]'::jsonb end) as skill(value) where lower(skill.value) in (${wanted}))`;
}

/**
 * No email went to them on or after `day`. A restricted actor's answer ignores
 * messages about applications outside their scope.
 */
function notContactedSinceSql(actor: WorkspaceSearchActor, day: string): SQL {
  const since = `${day}T00:00:00Z`;
  const visible = (applicationId: typeof mailMessages.applicationId | typeof candidateMessages.applicationId) =>
    isUnrestrictedScope(actor.scope)
      ? sql``
      : sql` and (${applicationId} is null or exists (select 1 from ${applications} inner join ${jobs} on ${jobs.id} = ${applications.jobId} where ${applications.id} = ${applicationId} and ${applications.workspaceId} = ${actor.workspaceId} and ${jobScopeSql(actor)}))`;
  return sql`(not exists (select 1 from ${mailMessages} where ${mailMessages.candidateId} = ${candidates.id} and ${mailMessages.workspaceId} = ${actor.workspaceId} and ${mailMessages.direction} = 'outbound' and ${mailMessages.receivedAt} >= ${since}::timestamptz${visible(mailMessages.applicationId)}) and not exists (select 1 from ${candidateMessages} where ${candidateMessages.candidateId} = ${candidates.id} and ${candidateMessages.workspaceId} = ${actor.workspaceId} and ${candidateMessages.direction} = 'outbound' and ${candidateMessages.createdAt} >= ${since}::timestamptz${visible(candidateMessages.applicationId)}))`;
}

/** Whether the filter asks about who the person is, not only where they are. */
function readsPersonalData(filter: CandidateFilter, registry: readonly CandidateFilterField[]): boolean {
  return Boolean(
    filter.q?.trim() ||
      filter.tag?.length ||
      filter.skill?.length ||
      filter.reason?.length ||
      registry.some((field) => field.personal && filter.custom?.[field.key]?.length),
  );
}

/**
 * What the filter itself asks about a candidate, without who may see whom. Only
 * for a list with its own visibility rule (the talent pool), which adds that
 * rule, the workspace and the live-record check itself.
 */
export function candidatePredicates(
  actor: WorkspaceSearchActor,
  filter: CandidateFilter,
  registry: readonly CandidateFilterField[] = candidateFilterFields,
): SQL[] {
  const joins = applicationJoins(actor);
  const predicates: (SQL | undefined)[] = [
    // "Stalled" asks for somebody to act, which nobody can for an anonymized person.
    filter.stalled || readsPersonalData(filter, registry) ? isNull(candidates.anonymizedAt) : undefined,
    filter.q?.trim() ? textSql(actor, filter.q) : undefined,
    hasApplicationFilters(filter) ||
    registry.some((field) => field.on === "application" && filter.custom?.[field.key]?.length)
      ? exists(
          db
            .select({ id: applications.id })
            .from(applications)
            .innerJoin(jobs, joins.jobs)
            .leftJoin(jobStages, joins.jobStages)
            .where(and(eq(applications.candidateId, candidates.id), applicationWhere(actor, filter, registry))),
        )
      : undefined,
    filter.tag?.length ? tagSql(actor, filter.tag, filter.tagMode ?? "any") : undefined,
    filter.skill?.length ? skillSql(filter.skill) : undefined,
    filter.inPool
      ? exists(
          db
            .select({ id: poolEntries.id })
            .from(poolEntries)
            .where(
              and(
                eq(poolEntries.workspaceId, actor.workspaceId),
                eq(poolEntries.candidateId, candidates.id),
                isNull(poolEntries.removedAt),
                poolEntryScopeSql(actor),
              ),
            ),
        )
      : undefined,
    filter.referred
      ? exists(
          db
            .select({ id: candidateReferrals.id })
            .from(candidateReferrals)
            .where(
              and(
                eq(candidateReferrals.workspaceId, actor.workspaceId),
                eq(candidateReferrals.candidateId, candidates.id),
              ),
            ),
        )
      : undefined,
    filter.contactedBefore ? notContactedSinceSql(actor, filter.contactedBefore) : undefined,
    ...fieldPredicates(actor, filter, "candidate", registry),
  ];
  return predicates.filter((predicate): predicate is SQL => Boolean(predicate));
}

/**
 * Predicates over `candidates` for a filter. Workspace and role scope come
 * first and are always present. Callers check `candidates:view`.
 */
export function candidateFilterSql(
  actor: WorkspaceSearchActor,
  filter: CandidateFilter,
  registry: readonly CandidateFilterField[] = candidateFilterFields,
): SQL[] {
  const visible: (SQL | undefined)[] = [
    eq(candidates.workspaceId, actor.workspaceId),
    isNull(candidates.deletedAt),
    // A restricted actor only sees candidates with an application in scope.
    candidateScopeSql(actor, candidates.id),
  ];
  return [
    ...visible.filter((predicate): predicate is SQL => Boolean(predicate)),
    ...candidatePredicates(actor, filter, registry),
  ];
}
