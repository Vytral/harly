import "server-only";

import { and, count, desc, eq, inArray, isNull, SQL } from "drizzle-orm";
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
  const workspace = { id: actor.workspaceId };
  const gravatarEnabled = await getWorkspaceGravatarEnabled(workspace.id);

  const conditions: SQL[] = [
    eq(poolEntries.workspaceId, workspace.id),
    isNull(poolEntries.removedAt),
    isNull(candidates.deletedAt),
  ];
  const visibleEntry = poolEntryScopeSql(actor);
  if (visibleEntry) conditions.push(visibleEntry);

  if (filters?.source) {
    conditions.push(eq(poolEntries.source, filters.source as PoolEntry["source"]));
  }

  const rows = await db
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
    })
    .from(poolEntries)
    .innerJoin(
      candidates,
      and(
        eq(poolEntries.candidateId, candidates.id),
        eq(candidates.workspaceId, workspace.id),
        isNull(candidates.deletedAt),
      ),
    )
    .where(and(...conditions))
    .orderBy(desc(poolEntries.addedAt));

  const candidateIds = rows.map((r) => r.candidateId);
  if (candidateIds.length === 0) return [];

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

  let poolCandidates: PoolCandidate[] = rows.map((row) => ({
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
