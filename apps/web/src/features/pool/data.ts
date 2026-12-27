import "server-only";

import { and, asc, count, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { db, type PoolEntry } from "@harly/db";
import {
  candidates,
  poolEntries,
  aiEvaluations,
  candidateTags,
  jobs,
} from "@harly/db";
import { candidateAvatarFallbackSrcs } from "@/lib/candidate-avatar";
import { getWorkspaceGravatarEnabled } from "@/lib/gravatar";
import {
  jobScopeSql,
  poolEntryScopeSql,
} from "@/features/search/scope";
import { hiddenScoreApplicationIds } from "@/features/evaluations/blind";
import { loadScoreFacts } from "@/features/evaluations/score-facts";
import type { ScoreFacts } from "@/lib/evaluation/score-facts";
import { resolveSearchActor } from "@/features/search/workspace-search";
import type { WorkspaceSearchActor } from "@/features/search/scope";
import type { PoolFilter, PoolSource } from "@/features/pool/url-filters";
import { requirePermission } from "@/features/workspaces/permissions-server";

export type PoolCandidate = {
  poolEntryId: string;
  candidateId: string;
  firstName: string;
  lastName: string;
  email: string;
  avatarUrl: string | null;
  avatarFallbackSrcs: string[];
  headline: string | null;
  location: string | null;
  skills: string[];
  experienceYears: number | null;
  source: string;
  reason: string | null;
  addedAt: Date;
  tags: string[];
  bestScore: number | null;
  bestRecommendation: string | null;
  /** Score with its evidence coverage, when there is an evaluation. */
  scoreFacts?: ScoreFacts | null;
  /** Blind feedback: the viewer owes feedback on the application behind it. */
  evaluationHidden?: boolean;
};

/** Active entries of live candidates the actor may see. */
function activeEntries(actor: WorkspaceSearchActor): SQL[] {
  const conditions: SQL[] = [
    eq(poolEntries.workspaceId, actor.workspaceId),
    isNull(poolEntries.removedAt),
    isNull(candidates.deletedAt),
  ];
  const visibleEntry = poolEntryScopeSql(actor);
  if (visibleEntry) conditions.push(visibleEntry);
  return conditions;
}

const candidateOfEntry = (workspaceId: string) =>
  and(
    eq(poolEntries.candidateId, candidates.id),
    eq(candidates.workspaceId, workspaceId),
    isNull(candidates.deletedAt),
  );

function selectEntries(workspaceId: string) {
  return db
    .select({
      poolEntryId: poolEntries.id,
      candidateId: candidates.id,
      jobId: poolEntries.jobId,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      email: candidates.email,
      avatarUrl: candidates.avatarUrl,
      githubUrl: candidates.githubUrl,
      headline: candidates.headline,
      location: candidates.location,
      skills: candidates.skills,
      experienceYears: candidates.experienceYears,
      source: poolEntries.source,
      reason: poolEntries.reason,
      addedAt: poolEntries.addedAt,
      // Keeps the microseconds a JS Date would drop, for the cursor.
      position: sql<string>`to_char((${poolEntries.addedAt}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(poolEntries)
    .innerJoin(candidates, candidateOfEntry(workspaceId))
    .$dynamic();
}

type EntryRow = Awaited<ReturnType<typeof selectEntries>>[number];

export async function listPoolCandidates(filters?: {
  search?: string;
  tags?: string[];
  source?: string;
  minExperience?: number;
  maxExperience?: number;
  skills?: string[];
}): Promise<PoolCandidate[]> {
  await requirePermission("candidates:view");
  const actor = await resolveSearchActor();

  const conditions = activeEntries(actor);
  if (filters?.source) {
    conditions.push(eq(poolEntries.source, filters.source as PoolEntry["source"]));
  }
  const rows = await selectEntries(actor.workspaceId)
    .where(and(...conditions))
    .orderBy(desc(poolEntries.addedAt));
  let poolCandidates = await hydrate(actor, rows);

  // Client-side filters for fields not easy to filter in SQL
  if (filters?.search) {
    const q = filters.search.toLowerCase();
    poolCandidates = poolCandidates.filter(
      (c) =>
        c.firstName.toLowerCase().includes(q) ||
        c.lastName.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q),
    );
  }

  if (filters?.tags && filters.tags.length > 0) {
    poolCandidates = poolCandidates.filter((c) =>
      filters.tags!.some((t) => c.tags.includes(t)),
    );
  }

  if (filters?.skills && filters.skills.length > 0) {
    poolCandidates = poolCandidates.filter((c) =>
      filters.skills!.some((s) =>
        c.skills.some((cs) => cs.toLowerCase().includes(s.toLowerCase())),
      ),
    );
  }

  if (filters?.minExperience != null) {
    poolCandidates = poolCandidates.filter(
      (c) =>
        c.experienceYears != null && c.experienceYears >= filters.minExperience!,
    );
  }

  if (filters?.maxExperience != null) {
    poolCandidates = poolCandidates.filter(
      (c) =>
        c.experienceYears != null && c.experienceYears <= filters.maxExperience!,
    );
  }

  return poolCandidates;
}

/** Tags and the score of the entry's own job, for exactly these rows. */
async function hydrate(actor: WorkspaceSearchActor, rows: EntryRow[]): Promise<PoolCandidate[]> {
  const workspace = { id: actor.workspaceId };
  const candidateIds = rows.map((r) => r.candidateId);
  if (candidateIds.length === 0) return [];
  const gravatarEnabled = await getWorkspaceGravatarEnabled(workspace.id);

  // Get tags for all pool candidates
  const tagsRows = await db
    .select({
      candidateId: candidateTags.candidateId,
      label: candidateTags.label,
    })
    .from(candidateTags)
    .where(
      and(
        eq(candidateTags.workspaceId, workspace.id),
        inArray(candidateTags.candidateId, candidateIds),
      ),
    );

  const tagsByCandidate = new Map<string, string[]>();
  for (const tag of tagsRows) {
    const existing = tagsByCandidate.get(tag.candidateId) ?? [];
    existing.push(tag.label);
    tagsByCandidate.set(tag.candidateId, existing);
  }

  // Only use an evaluation for the job that contextualizes the active pool
  // entry. A Talent Pool candidate without a job context must not inherit a
  // score from an unrelated historical application.
  const evalRows = await db
    .select({
      candidateId: aiEvaluations.candidateId,
      jobId: aiEvaluations.jobId,
      applicationId: aiEvaluations.applicationId,
      score: aiEvaluations.score,
      recommendation: aiEvaluations.recommendation,
    })
    .from(aiEvaluations)
    .innerJoin(
      poolEntries,
      and(
        eq(poolEntries.workspaceId, workspace.id),
        eq(poolEntries.candidateId, aiEvaluations.candidateId),
        eq(poolEntries.jobId, aiEvaluations.jobId),
        isNull(poolEntries.removedAt),
      ),
    )
    .where(
      and(
        eq(aiEvaluations.workspaceId, workspace.id),
        inArray(aiEvaluations.candidateId, candidateIds),
      ),
    );

  const hidden = await hiddenScoreApplicationIds(
    actor,
    evalRows.map((row) => row.applicationId),
  );
  const scoreFacts = await loadScoreFacts(
    workspace.id,
    evalRows.map((row) => row.applicationId).filter((id) => !hidden.has(id)),
  );
  const evaluationByPoolContext = new Map<string, (typeof evalRows)[number]>();
  for (const ev of evalRows) {
    const key = `${ev.candidateId}:${ev.jobId}`;
    const existing = evaluationByPoolContext.get(key);
    // Any score outranks none; a withheld one wins, so nothing about it leaks.
    if (
      !existing ||
      hidden.has(ev.applicationId) ||
      (!hidden.has(existing.applicationId) && (ev.score ?? -1) > (existing.score ?? -1))
    ) {
      evaluationByPoolContext.set(key, ev);
    }
  }

  return rows.map((row) => ({
    poolEntryId: row.poolEntryId,
    candidateId: row.candidateId,
    firstName: row.firstName,
    lastName: row.lastName,
    email: row.email,
    avatarUrl: row.avatarUrl,
    avatarFallbackSrcs: candidateAvatarFallbackSrcs(row.email, row.githubUrl, { gravatarEnabled }),
    headline: row.headline,
    location: row.location,
    skills: (row.skills as string[]) ?? [],
    experienceYears: row.experienceYears,
    source: row.source,
    reason: row.reason,
    addedAt: row.addedAt,
    tags: tagsByCandidate.get(row.candidateId) ?? [],
    ...(() => {
      const best = evaluationByPoolContext.get(`${row.candidateId}:${row.jobId}`);
      if (best && hidden.has(best.applicationId)) {
        return { bestScore: null, bestRecommendation: null, evaluationHidden: true };
      }
      return {
        bestScore: best?.score ?? null,
        bestRecommendation: best?.recommendation ?? null,
        scoreFacts: best ? (scoreFacts.get(best.applicationId) ?? null) : null,
      };
    })(),
  }));
}

export const POOL_PAGE_SIZE = 50;

const likePattern = (value: string) => `%${value.replace(/[\\%_]/g, "\\$&")}%`;

const skillsOf = sql`jsonb_array_elements_text(case when jsonb_typeof(${candidates.skills}) = 'array' then ${candidates.skills} else '[]'::jsonb end) as skill(value)`;

function filterSql(actor: WorkspaceSearchActor, filter: PoolFilter): SQL[] {
  const conditions = activeEntries(actor);
  if (filter.q) {
    const pattern = likePattern(filter.q.toLowerCase());
    conditions.push(
      or(
        sql`lower(${candidates.firstName} || ' ' || ${candidates.lastName}) like ${pattern}`,
        sql`lower(${candidates.email}) like ${pattern}`,
        sql`exists (select 1 from ${skillsOf} where lower(skill.value) like ${pattern})`,
      )!,
    );
  }
  if (filter.source.length) conditions.push(inArray(poolEntries.source, filter.source));
  if (filter.tag.length) {
    conditions.push(
      sql`exists (select 1 from ${candidateTags} where ${candidateTags.workspaceId} = ${actor.workspaceId} and ${candidateTags.candidateId} = ${candidates.id} and ${inArray(candidateTags.label, filter.tag)})`,
    );
  }
  if (filter.skill.length) {
    const wanted = sql.join(filter.skill.map((skill) => sql`${skill.toLowerCase()}`), sql`, `);
    conditions.push(sql`exists (select 1 from ${skillsOf} where lower(skill.value) in (${wanted}))`);
  }
  return conditions;
}

const CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export type PoolPage = { rows: PoolCandidate[]; total: number; nextCursor: string | null };

/** One page of the pool, newest entry first; the next starts after its last entry. */
export async function listPoolPage(
  filter: PoolFilter,
  { cursor, limit = POOL_PAGE_SIZE }: { cursor?: string; limit?: number } = {},
): Promise<PoolPage> {
  await requirePermission("candidates:view");
  const actor = await resolveSearchActor();
  const where = filterSql(actor, filter);
  const after = cursor ? CURSOR.exec(cursor) : null;
  if (cursor && !after) throw new Error("Invalid pool cursor");

  const [found, [counted]] = await Promise.all([
    selectEntries(actor.workspaceId)
      .where(
        and(
          ...where,
          after
            ? sql`(${poolEntries.addedAt}, ${poolEntries.id}) < (${after[1]}::timestamptz, ${after[2]}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(poolEntries.addedAt), desc(poolEntries.id))
      .limit(limit + 1),
    db
      .select({ total: count() })
      .from(poolEntries)
      .innerJoin(candidates, candidateOfEntry(actor.workspaceId))
      .where(and(...where)),
  ]);

  const page = found.slice(0, limit);
  const last = page.at(-1);
  return {
    rows: await hydrate(actor, page),
    total: Number(counted?.total ?? 0),
    nextCursor: found.length > limit && last ? `${last.position}_${last.poolEntryId}` : null,
  };
}

/** The sources and tags the pool's filters offer: only what the actor can see. */
export async function getPoolFacets(): Promise<{ sources: PoolSource[]; tags: string[] }> {
  await requirePermission("candidates:view");
  const actor = await resolveSearchActor();
  const [sources, tags] = await Promise.all([
    db
      .selectDistinct({ value: poolEntries.source })
      .from(poolEntries)
      .innerJoin(candidates, candidateOfEntry(actor.workspaceId))
      .where(and(...activeEntries(actor))),
    db
      .selectDistinct({ value: candidateTags.label })
      .from(candidateTags)
      .innerJoin(candidates, eq(candidates.id, candidateTags.candidateId))
      .innerJoin(poolEntries, candidateOfEntry(actor.workspaceId))
      .where(and(eq(candidateTags.workspaceId, actor.workspaceId), ...activeEntries(actor)))
      .orderBy(asc(candidateTags.label)),
  ]);
  return { sources: sources.map((row) => row.value).sort(), tags: tags.map((row) => row.value) };
}

export async function isCandidateInPool(
  candidateId: string,
): Promise<{ inPool: boolean; poolEntryId?: string }> {
  await requirePermission("candidates:view");
  const actor = await resolveSearchActor();
  const workspace = { id: actor.workspaceId };
  const visibleEntry = poolEntryScopeSql(actor);

  const [entry] = await db
    .select({ id: poolEntries.id })
    .from(poolEntries)
    .innerJoin(
      candidates,
      and(
        eq(poolEntries.candidateId, candidates.id),
        eq(candidates.workspaceId, workspace.id),
        isNull(candidates.deletedAt),
      ),
    )
    .where(
      and(
        eq(poolEntries.workspaceId, workspace.id),
        eq(poolEntries.candidateId, candidateId),
        isNull(poolEntries.removedAt),
        isNull(candidates.deletedAt),
        visibleEntry,
      ),
    )
    .limit(1);

  return entry ? { inPool: true, poolEntryId: entry.id } : { inPool: false };
}

export async function getPoolStats(): Promise<{
  total: number;
  bySource: Record<string, number>;
}> {
  await requirePermission("candidates:view");
  const actor = await resolveSearchActor();
  const workspace = { id: actor.workspaceId };
  const visibleEntry = poolEntryScopeSql(actor);

  const rows = await db
    .select({
      source: poolEntries.source,
      count: count(),
    })
    .from(poolEntries)
    .where(
      and(
        eq(poolEntries.workspaceId, workspace.id),
        isNull(poolEntries.removedAt),
        visibleEntry,
      ),
    )
    .groupBy(poolEntries.source);

  const bySource: Record<string, number> = {};
  let total = 0;
  for (const row of rows) {
    bySource[row.source] = row.count;
    total += row.count;
  }

  return { total, bySource };
}

export type OpenJob = {
  id: string;
  title: string;
  department: string | null;
  location: string | null;
};

export async function listOpenJobs(): Promise<OpenJob[]> {
  await requirePermission("jobs:view");
  const actor = await resolveSearchActor();
  const workspace = { id: actor.workspaceId };

  const rows = await db
    .select({
      id: jobs.id,
      title: jobs.title,
      department: jobs.department,
      location: jobs.location,
    })
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, workspace.id),
        eq(jobs.status, "open"),
        isNull(jobs.deletedAt),
        jobScopeSql(actor),
      ),
    )
    .orderBy(desc(jobs.createdAt));

  return rows;
}
