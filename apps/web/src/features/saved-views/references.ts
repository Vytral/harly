import "server-only";

import { shownSourceSql } from "@/features/applications/imported";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";

import {
  applications,
  candidateTags,
  candidates,
  db,
  jobStages,
  jobs,
  member,
  poolEntries,
  rejectionReasons,
} from "@harly/db";

import {
  candidateScopeSql,
  isUnrestrictedScope,
  jobScopeSql,
  poolEntryScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";

import {
  UNAVAILABLE_ID,
  UNAVAILABLE_VALUE,
  type MissingReference,
  type SavedViewSurface,
  type ViewReferenceKind,
} from "./shared";

/** `stageId` is the pipeline's stage tab; it reads as a stage to people. */
type Lookup = ViewReferenceKind | "stageId";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PARAMS: Record<SavedViewSurface, Record<string, Lookup>> = {
  candidates: {
    job: "job",
    role: "role",
    dept: "dept",
    stage: "stage",
    tag: "tag",
    skill: "skill",
    source: "source",
    owner: "owner",
    reason: "reason",
  },
  pipeline: {
    job: "job",
    jobId: "job",
    stage: "stageId",
    tag: "tag",
    skill: "skill",
    source: "source",
    owner: "owner",
    reason: "reason",
  },
  tasks: { owner: "owner" },
  pool: { tag: "tag", skill: "skill", role: "role" },
};

/** Words the filters understand by themselves. */
const BUILT_IN: Partial<Record<Lookup, readonly string[]>> = {
  owner: ["me", "none"],
  stageId: ["all"],
};

const ID_LOOKUPS: Lookup[] = ["job", "stageId"];

type Wanted = Map<Lookup, Set<string>>;

/** Of the wanted values of one kind, those the reader can see. One query. */
async function visibleValues(
  actor: WorkspaceSearchActor,
  surface: SavedViewSurface,
  kind: Lookup,
  values: string[],
): Promise<string[]> {
  const workspaceId = actor.workspaceId;
  const ids = values.filter((value) => UUID.test(value));
  const liveJobs = and(eq(jobs.workspaceId, workspaceId), isNull(jobs.deletedAt), jobScopeSql(actor));
  const inStageJob = and(eq(jobs.id, jobStages.jobId), liveJobs);
  const liveStages = and(eq(jobStages.workspaceId, workspaceId), isNull(jobStages.archivedAt));
  const people = and(
    eq(candidates.workspaceId, workspaceId),
    isNull(candidates.deletedAt),
    isNull(candidates.anonymizedAt),
    candidateScopeSql(actor, candidates.id),
  );
  // The pool shows entries by their own scope, so its tags and skills follow them.
  const inPool = sql`exists (select 1 from ${poolEntries} where ${poolEntries.candidateId} = ${candidates.id} and ${poolEntries.workspaceId} = ${workspaceId} and ${poolEntries.removedAt} is null and ${poolEntryScopeSql(actor) ?? sql`true`})`;
  const reachable =
    surface === "pool"
      ? and(eq(candidates.workspaceId, workspaceId), isNull(candidates.deletedAt), inPool)
      : people;
  const read = async (query: Promise<{ value: string | null }[]>) =>
    (await query).flatMap((row) => (row.value === null ? [] : [row.value]));

  switch (kind) {
    case "job":
      return ids.length === 0
        ? []
        : read(db.select({ value: jobs.id }).from(jobs).where(and(liveJobs, inArray(jobs.id, ids))));
    case "role":
      return read(
        db.selectDistinct({ value: jobs.title }).from(jobs).where(and(liveJobs, inArray(jobs.title, values))),
      );
    case "dept":
      return read(
        db
          .selectDistinct({ value: jobs.department })
          .from(jobs)
          .where(and(liveJobs, inArray(jobs.department, values))),
      );
    case "stage":
      return read(
        db
          .selectDistinct({ value: jobStages.name })
          .from(jobStages)
          .innerJoin(jobs, inStageJob)
          .where(and(liveStages, inArray(jobStages.name, values))),
      );
    case "stageId":
      return ids.length === 0
        ? []
        : read(
            db
              .select({ value: jobStages.id })
              .from(jobStages)
              .innerJoin(jobs, inStageJob)
              .where(and(liveStages, inArray(jobStages.id, ids))),
          );
    case "tag":
      return read(
        db
          .selectDistinct({ value: candidateTags.label })
          .from(candidateTags)
          .innerJoin(candidates, eq(candidates.id, candidateTags.candidateId))
          .where(
            and(
              eq(candidateTags.workspaceId, workspaceId),
              reachable,
              inArray(candidateTags.label, values),
            ),
          ),
      );
    case "skill": {
      const lower = sql.join(values.map((value) => sql`${value.toLowerCase()}`), sql`, `);
      const rows = await db.execute<{ value: string }>(sql`
        select distinct lower(skill.value) as value from ${candidates}
        cross join lateral jsonb_array_elements_text(
          case when jsonb_typeof(${candidates.skills}) = 'array' then ${candidates.skills} else '[]'::jsonb end
        ) as skill(value)
        where lower(skill.value) in (${lower}) and ${reachable}
      `);
      const found = new Set([...rows].map((row) => row.value));
      return values.filter((value) => found.has(value.toLowerCase()));
    }
    case "source":
      return read(
        db
          .selectDistinct({ value: shownSourceSql() })
          .from(applications)
          .innerJoin(jobs, and(eq(jobs.id, applications.jobId), liveJobs))
          .where(and(eq(applications.workspaceId, workspaceId), inArray(shownSourceSql(), values))),
      );
    case "owner":
      return read(
        db
          .select({ value: member.userId })
          .from(member)
          .where(and(eq(member.organizationId, workspaceId), inArray(member.userId, values))),
      );
    case "reason": {
      const [catalog, used] = await Promise.all([
        read(
          db
            .select({ value: rejectionReasons.code })
            .from(rejectionReasons)
            .where(and(eq(rejectionReasons.workspaceId, workspaceId), inArray(rejectionReasons.code, values))),
        ),
        read(
          db
            .selectDistinct({ value: applications.rejectionReasonCode })
            .from(applications)
            .innerJoin(jobs, and(eq(jobs.id, applications.jobId), liveJobs))
            .where(
              and(
                eq(applications.workspaceId, workspaceId),
                isNotNull(applications.rejectionReasonCode),
                inArray(applications.rejectionReasonCode, values),
              ),
            ),
        ),
      ]);
      return [...catalog, ...used];
    }
  }
}

export type ResolvedQuery = { query: string; missing: MissingReference[] };

/**
 * What each stored query looks like to one reader: which of its values point at
 * nothing they can see, and, for a shared view read by someone with a limited
 * job scope, the query with those values blanked out. The number of database
 * queries does not grow with the number of views.
 */
export async function resolveViewQueries(
  actor: WorkspaceSearchActor,
  surface: SavedViewSurface,
  views: readonly { query: string; shared: boolean }[],
): Promise<ResolvedQuery[]> {
  const params = PARAMS[surface];
  const parsed = views.map((view) => new URLSearchParams(view.query));
  const wanted: Wanted = new Map();
  for (const query of parsed) {
    for (const [key, value] of query) {
      const kind = params[key];
      if (!kind || BUILT_IN[kind]?.includes(value)) continue;
      wanted.set(kind, (wanted.get(kind) ?? new Set()).add(value));
    }
  }
  const visible = new Map(
    await Promise.all(
      [...wanted].map(
        async ([kind, values]) =>
          [kind, new Set(await visibleValues(actor, surface, kind, [...values]))] as const,
      ),
    ),
  );
  const unrestricted = isUnrestrictedScope(actor.scope);

  return views.map((view, index) => {
    const missing: MissingReference[] = [];
    const redact = view.shared && !unrestricted;
    const next = new URLSearchParams();
    for (const [key, value] of parsed[index]!) {
      const kind = params[key];
      if (!kind || BUILT_IN[kind]?.includes(value) || visible.get(kind)?.has(value)) {
        next.append(key, value);
        continue;
      }
      const isId = ID_LOOKUPS.includes(kind) || kind === "owner";
      missing.push({
        kind: kind === "stageId" ? "stage" : kind,
        value: unrestricted && !isId ? value : null,
      });
      next.append(
        key,
        redact ? (ID_LOOKUPS.includes(kind) ? UNAVAILABLE_ID : UNAVAILABLE_VALUE) : value,
      );
    }
    return { query: redact ? next.toString() : view.query, missing };
  });
}
