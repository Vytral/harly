import "server-only";

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";

import { applications, candidates, db, jobStages, jobs } from "@harly/db";

import { parseCandidateFilter } from "@/features/filters/candidate-filter";
import { listCandidateIds } from "@/features/filters/candidate-page";
import { pipelineFilter } from "@/features/pipeline/filter";
import { pipelineWhere } from "@/features/pipeline/filter-sql";
import { listPoolIds } from "@/features/pool/data";
import { parsePoolFilter } from "@/features/pool/url-filters";
import type { WorkspaceSearchActor } from "@/features/search/scope";

import type { TargetRef } from "./classify";
import { APPLICATION_ACTIONS, MAX_BULK_TARGETS, type BulkActionKind, type BulkSelection } from "./types";

export type Selected = {
  refs: TargetRef[];
  /** Matching people without an application, for an action that needs one. */
  noApplication: number;
  tooMany: boolean;
};

const params = (search: string) => new URLSearchParams(search);

/**
 * The records a selection names right now. A filter is read once, here, for the
 * preview; the run then holds exactly those ids.
 */
export async function resolveSelection(
  actor: WorkspaceSearchActor,
  action: BulkActionKind,
  selection: BulkSelection,
): Promise<Selected> {
  const onApplication = APPLICATION_ACTIONS.has(action);
  let pairs: { candidateId: string | null; applicationId: string | null }[];

  if (selection.kind === "ids") {
    if (onApplication) {
      pairs = (selection.applicationIds ?? []).map((applicationId) => ({
        applicationId,
        candidateId: null,
      }));
    } else if (selection.candidateIds) {
      pairs = selection.candidateIds.map((candidateId) => ({ candidateId, applicationId: null }));
    } else {
      // A list of applications, for an action on the people behind them.
      const ids = selection.applicationIds ?? [];
      pairs = ids.length
        ? await db
            .select({ candidateId: applications.candidateId, applicationId: applications.id })
            .from(applications)
            .where(and(eq(applications.workspaceId, actor.workspaceId), inArray(applications.id, ids)))
        : [];
    }
  } else if (selection.kind === "pool") {
    // People, not applications: an action on applications finds none.
    const ids = await listPoolIds(actor, parsePoolFilter(params(selection.search)), MAX_BULK_TARGETS + 1);
    pairs = ids.map((candidateId) => ({ candidateId, applicationId: null }));
  } else if (selection.kind === "directory") {
    pairs = await listCandidateIds(actor, parseCandidateFilter(params(selection.search)), {
      max: MAX_BULK_TARGETS + 1,
    });
  } else {
    pairs = await db
      .select({ candidateId: applications.candidateId, applicationId: applications.id })
      .from(applications)
      .innerJoin(
        candidates,
        and(eq(candidates.id, applications.candidateId), eq(candidates.workspaceId, actor.workspaceId)),
      )
      .innerJoin(
        jobs,
        and(eq(jobs.id, applications.jobId), eq(jobs.workspaceId, actor.workspaceId), isNull(jobs.deletedAt)),
      )
      .leftJoin(jobStages, eq(jobStages.id, applications.currentStageId))
      .where(
        and(
          eq(applications.jobId, selection.jobId),
          selection.stageId ? eq(applications.currentStageId, selection.stageId) : undefined,
          pipelineWhere(actor, pipelineFilter(params(selection.search))),
        ),
      )
      .orderBy(asc(sql`${jobStages.order}`), asc(applications.pipelineOrder), asc(applications.id))
      .limit(MAX_BULK_TARGETS + 1);
  }

  const tooMany = pairs.length > MAX_BULK_TARGETS;
  const seen = new Set<string>();
  const refs: TargetRef[] = [];
  let noApplication = 0;
  for (const pair of pairs.slice(0, MAX_BULK_TARGETS)) {
    if (onApplication && !pair.applicationId) {
      noApplication += 1;
      continue;
    }
    const ref = onApplication
      ? { candidateId: pair.candidateId, applicationId: pair.applicationId }
      : { candidateId: pair.candidateId, applicationId: null };
    const key = onApplication ? ref.applicationId! : ref.candidateId!;
    if (!seen.has(key)) {
      seen.add(key);
      refs.push(ref);
    }
  }
  return { refs, noApplication, tooMany };
}
