import "server-only";

import { shownSourceSql } from "@/features/applications/imported";
import { and, asc, desc, eq, inArray, max, sql, type SQL } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";

import {
  aiEvaluations,
  applications,
  applicationStageHistory,
  candidateReferrals,
  candidates,
  db,
  jobs,
  jobStages,
  offers,
  user as authUsers,
} from "@harly/db";

import { hiddenScoreApplicationIds } from "@/features/evaluations/blind";
import { loadScoreFacts } from "@/features/evaluations/score-facts";
import { shareableEvaluationText } from "@/features/evaluations/shareable-text";
import type { CandidateFilter } from "@/features/filters/candidate-filter";
import { applicationJoins } from "@/features/filters/candidate-sql";
import { InvalidCursorError } from "@/features/filters/cursor";
import type { PipelineApplication } from "@/features/pipeline/data";
import { pipelineWhere } from "@/features/pipeline/filter-sql";
import { ALL_STAGES } from "@/features/pipeline/paging";
import { effectiveSlaDays } from "@/features/pipeline/sla";
import { actorHasPermission, type WorkspaceSearchActor } from "@/features/search/scope";
import { candidateAvatarFallbackSrcs } from "@/lib/candidate-avatar";
import { getWorkspaceGravatarEnabled } from "@/lib/gravatar";

/** One stage (or the whole job) read from a cursor. */
export type PipelineWindow = { key: string; limit: number; cursor?: string | null };

export type PipelinePage = {
  /** The cards of every window, once each, in window then column order. */
  applications: PipelineApplication[];
  /** Per window key: its card ids, in column order. */
  windows: Record<string, string[]>;
  /** Matching applications per stage id. */
  counts: Record<string, number>;
  total: number;
  /** Per window key: where its next cards start, or null at the end. */
  cursors: Record<string, string | null>;
};

const EMPTY_PAGE: PipelinePage = { applications: [], windows: {}, counts: {}, total: 0, cursors: {} };

/** Column order: pipeline order, newest application first, id. */
export const pipelineColumnOrder = [
  asc(applications.pipelineOrder),
  desc(applications.appliedAt),
  asc(applications.id),
] as const;

type Position = { order: number; applied: string; id: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXACT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

/** Text form of `applied_at` that keeps the microseconds a JS Date would drop. */
export const exactAppliedAt = sql<string>`to_char(${applications.appliedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const encodeCursor = ({ order, applied, id }: Position) =>
  Buffer.from(JSON.stringify([order, applied, id]), "utf8").toString("base64url");

function decodeCursor(raw: string): Position {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw new InvalidCursorError();
  }
  const [order, applied, id] = Array.isArray(value) ? value : [];
  if (!Number.isSafeInteger(order) || !EXACT.test(String(applied)) || !UUID.test(String(id))) {
    throw new InvalidCursorError();
  }
  return { order: order as number, applied: String(applied), id: String(id) };
}

/** Rows strictly after a position. The first term lets the index skip the rows before. */
function after({ order, applied, id }: Position): SQL {
  const at = sql`${applied}::timestamptz`;
  return sql`(${applications.pipelineOrder} >= ${order} and (${applications.pipelineOrder} > ${order} or ${applications.appliedAt} < ${at} or (${applications.appliedAt} = ${at} and ${applications.id} > ${id}::uuid)))`;
}

/** The joins every pipeline predicate expects next to `applications`. */
function pipelineJoins(actor: WorkspaceSearchActor) {
  return {
    candidates: and(
      eq(candidates.workspaceId, actor.workspaceId),
      eq(candidates.id, applications.candidateId),
    )!,
    ...applicationJoins(actor),
  };
}

/** The ids of every window, in one statement however many stages there are. */
async function readWindows(
  actor: WorkspaceSearchActor,
  where: SQL,
  windows: readonly PipelineWindow[],
) {
  const on = pipelineJoins(actor);
  const queries = windows.map((window, index) =>
    db
      .select({
        window: sql<number>`${sql.raw(String(index))}`.as("page_window"),
        id: applications.id,
        order: applications.pipelineOrder,
        applied: exactAppliedAt,
      })
      .from(applications)
      .innerJoin(candidates, on.candidates)
      .innerJoin(jobs, on.jobs)
      .leftJoin(jobStages, on.jobStages)
      .where(
        and(
          where,
          window.key === ALL_STAGES ? undefined : eq(applications.currentStageId, window.key),
          window.cursor ? after(decodeCursor(window.cursor)) : undefined,
        ),
      )
      .orderBy(...pipelineColumnOrder)
      .limit(window.limit + 1),
  );
  const [first, second, ...rest] = queries;
  if (!first) return [];
  const rows = await (second ? unionAll(first, second, ...rest) : first);
  return windows.map((window, index) => {
    // A union does not promise to keep each branch's order.
    const found = rows
      .filter((row) => Number(row.window) === index)
      .sort(
        (a, b) =>
          a.order - b.order || b.applied.localeCompare(a.applied) || (a.id < b.id ? -1 : 1),
      );
    const shown = found.slice(0, window.limit);
    const last = shown.at(-1);
    return {
      key: window.key,
      ids: shown.map((row) => row.id),
      nextCursor: found.length > window.limit && last ? encodeCursor(last) : null,
    };
  });
}

type EvaluationColumns = {
  id: string;
  rubricId: string | null;
  aiScore: number | null;
  aiRecommendation: PipelineApplication["aiRecommendation"];
  aiSummary: string | null;
  evidenceCoverage: number | null;
};

/**
 * What the actor may read of each row's evaluation. Every pipeline read goes
 * through here: the summary can repeat private criteria, and blind feedback
 * keeps the whole evaluation from a panelist who has not submitted theirs.
 */
export async function readableEvaluations<T extends EvaluationColumns>(
  actor: WorkspaceSearchActor,
  rows: T[],
) {
  const ids = rows.map((row) => row.id);
  const hidden = await hiddenScoreApplicationIds(actor, ids);
  const [facts, shareable] = await Promise.all([
    loadScoreFacts(actor.workspaceId, ids.filter((id) => !hidden.has(id))),
    shareableEvaluationText(rows, actor),
  ]);
  return shareable.map(({ rubricId, ...row }) => {
    void rubricId;
    const blank = hidden.has(row.id)
      ? { aiScore: null, aiRecommendation: null, aiSummary: null, evidenceCoverage: null }
      : {};
    return {
      ...row,
      ...blank,
      scoreFacts: facts.get(row.id) ?? null,
      evaluationHidden: hidden.has(row.id),
    };
  });
}

/** The cards for `ids`, in no particular order. */
async function readCards(
  actor: WorkspaceSearchActor,
  ids: string[],
): Promise<Map<string, PipelineApplication>> {
  if (ids.length === 0) return new Map();
  const workspaceId = actor.workspaceId;
  const lastMove = db
    .select({
      applicationId: applicationStageHistory.applicationId,
      createdAt: max(applicationStageHistory.createdAt).as("last_stage_moved_at"),
    })
    .from(applicationStageHistory)
    .where(
      and(
        eq(applicationStageHistory.workspaceId, workspaceId),
        inArray(applicationStageHistory.applicationId, ids),
      ),
    )
    .groupBy(applicationStageHistory.applicationId)
    .as("latest_stage_move");

  const on = pipelineJoins(actor);
  const [rows, featured, gravatarEnabled] = await Promise.all([
    db
      .select({
      id: applications.id,
      workspaceId: applications.workspaceId,
      jobId: applications.jobId,
      jobTitle: jobs.title,
      candidateId: candidates.id,
      currentStageId: applications.currentStageId,
      pipelineOrder: applications.pipelineOrder,
      candidateFirstName: candidates.firstName,
      candidateLastName: candidates.lastName,
      candidateEmail: candidates.email,
      candidateHeadline: candidates.headline,
      candidateAvatarUrl: candidates.avatarUrl,
      candidateGithubUrl: candidates.githubUrl,
      source: shownSourceSql(),
      status: applications.status,
      appliedAt: applications.appliedAt,
      createdAt: applications.createdAt,
      lastStageMovedAt: lastMove.createdAt,
      stageSlaDays: jobStages.slaDays,
      ownerId: applications.ownerId,
      ownerName: authUsers.name,
      ownerImage: authUsers.image,
      aiScore: aiEvaluations.score,
      evidenceCoverage: aiEvaluations.evidenceCoverage,
      evaluationSource: aiEvaluations.source,
      evaluationEngineVersion: aiEvaluations.engineVersion,
      aiRecommendation: aiEvaluations.recommendation,
      aiSummary: aiEvaluations.summary,
      rubricId: aiEvaluations.rubricId,
      aiUsedResume: aiEvaluations.usedResume,
      hasAcceptedOffer: sql<boolean>`exists (
        select 1 from ${offers}
        where ${offers.workspaceId} = ${workspaceId}
          and ${offers.applicationId} = ${applications.id}
          and ${offers.status} = 'accepted'
      )`,
      })
      .from(applications)
      .innerJoin(candidates, on.candidates)
      .innerJoin(jobs, on.jobs)
      .leftJoin(jobStages, on.jobStages)
      .leftJoin(lastMove, eq(lastMove.applicationId, applications.id))
      .leftJoin(authUsers, eq(authUsers.id, applications.ownerId))
      .leftJoin(
        aiEvaluations,
        and(eq(aiEvaluations.workspaceId, workspaceId), eq(aiEvaluations.applicationId, applications.id)),
      )
      .where(and(eq(applications.workspaceId, workspaceId), inArray(applications.id, ids))),
    db
      .selectDistinct({ applicationId: applications.id })
      .from(candidateReferrals)
      .innerJoin(applications, eq(applications.candidateId, candidateReferrals.candidateId))
      .where(
        and(
          eq(candidateReferrals.workspaceId, workspaceId),
          eq(candidateReferrals.featured, true),
          inArray(applications.id, ids),
        ),
      ),
    getWorkspaceGravatarEnabled(workspaceId),
  ]);
  const featuredIds = new Set(featured.map((row) => row.applicationId));
  const readable = await readableEvaluations(actor, rows);

  return new Map(
    readable.map(({ candidateGithubUrl, stageSlaDays, ...row }) => [
      row.id,
      {
        ...row,
        isFeaturedReferral: featuredIds.has(row.id),
        slaDays: effectiveSlaDays(stageSlaDays),
        evaluationSource:
          row.evaluationSource === "rules" ? "rules" : row.evaluationSource ? "ai" : null,
        candidateAvatarFallbackSrcs: candidateAvatarFallbackSrcs(
          row.candidateEmail,
          candidateGithubUrl,
          { gravatarEnabled },
        ),
        appliedAt: row.appliedAt.toISOString(),
        createdAt: row.createdAt.toISOString(),
        lastStageMovedAt: row.lastStageMovedAt ? new Date(row.lastStageMovedAt).toISOString() : null,
      },
    ]),
  );
}

/**
 * Stage counts plus the requested windows of one job. Empty without
 * `candidates:view` or when the job is outside the actor's scope.
 */
export async function loadPipelinePage(
  actor: WorkspaceSearchActor,
  jobId: string,
  filter: CandidateFilter,
  windows: readonly PipelineWindow[],
): Promise<PipelinePage> {
  if (!actorHasPermission(actor, "candidates:view")) return EMPTY_PAGE;
  const on = pipelineJoins(actor);
  const where = and(eq(applications.jobId, jobId), pipelineWhere(actor, filter))!;
  const [slices, countRows] = await Promise.all([
    readWindows(actor, where, windows),
    db
      .select({ stageId: applications.currentStageId, value: sql<number>`count(*)::int` })
      .from(applications)
      .innerJoin(candidates, on.candidates)
      .innerJoin(jobs, on.jobs)
      .leftJoin(jobStages, on.jobStages)
      .where(where)
      .groupBy(applications.currentStageId),
  ]);
  const cards = await readCards(actor, [...new Set(slices.flatMap((slice) => slice.ids))]);
  const counts = Object.fromEntries(countRows.map((row) => [row.stageId, row.value]));
  return {
    applications: [...new Set(slices.flatMap((slice) => slice.ids))].flatMap((id) => cards.get(id) ?? []),
    windows: Object.fromEntries(slices.map((slice) => [slice.key, slice.ids])),
    counts,
    total: countRows.reduce((sum, row) => sum + row.value, 0),
    cursors: Object.fromEntries(slices.map((slice) => [slice.key, slice.nextCursor])),
  };
}
