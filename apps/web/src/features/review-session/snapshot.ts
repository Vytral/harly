import "server-only";

import { and, asc, count, eq, inArray, isNull, gte, lt, ne } from "drizzle-orm";

import { applications, candidates, db, interviews, jobs, jobStages } from "@harly/db";

import { parseCandidateFilter } from "@/features/filters/candidate-filter";
import { listCandidateIds } from "@/features/filters/candidate-page";
import { interviewIsMineSql } from "@/features/interviews/data";
import { pipelineFilter } from "@/features/pipeline/filter";
import { pipelineWhere } from "@/features/pipeline/filter-sql";
import { getWorkspaceTimeZone } from "@/features/reports/canonical";
import { resolveWindow } from "@/features/reports/window";
import { getReviewQueue } from "@/features/review/queue";
import {
  actorHasPermission,
  jobScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";

import { REVIEW_SESSION_LIMIT, type ReviewItem, type ReviewSource } from "./shared";

/** Applications the actor may see, in this workspace. */
function visibleApplications(actor: WorkspaceSearchActor) {
  return and(
    eq(applications.workspaceId, actor.workspaceId),
    isNull(candidates.deletedAt),
    isNull(jobs.deletedAt),
    jobScopeSql(actor),
  );
}

const joinCandidate = eq(candidates.id, applications.candidateId);
const joinJob = eq(jobs.id, applications.jobId);
const joinStage = eq(jobStages.id, applications.currentStageId);

async function resolveSourceIds(
  actor: WorkspaceSearchActor,
  source: ReviewSource,
): Promise<{ ids: string[]; total: number; title: string | null }> {
  switch (source.kind) {
    case "queue": {
      const queue = await getReviewQueue(actor, { limit: REVIEW_SESSION_LIMIT });
      return { ids: queue.items.map((item) => item.applicationId), total: queue.total, title: null };
    }
    case "ids":
      return { ids: source.applicationIds, total: source.applicationIds.length, title: null };
    case "filter": {
      const matched = await listCandidateIds(
        actor,
        parseCandidateFilter(new URLSearchParams(source.search)),
        { max: REVIEW_SESSION_LIMIT },
      );
      const ids = matched.flatMap((row) => row.applicationId ?? []);
      return { ids, total: ids.length, title: null };
    }
    case "stage": {
      const inStage = and(
        visibleApplications(actor),
        pipelineWhere(actor, pipelineFilter(new URLSearchParams(source.search ?? ""))),
        eq(applications.jobId, source.jobId),
        eq(applications.currentStageId, source.stageId),
        eq(applications.status, "active"),
      );
      const [rows, [matched], [stage]] = await Promise.all([
        db
          .select({ id: applications.id })
          .from(applications)
          .innerJoin(candidates, joinCandidate)
          .innerJoin(jobs, joinJob)
          .leftJoin(jobStages, joinStage)
          .where(inStage)
          .orderBy(asc(applications.pipelineOrder), asc(applications.appliedAt), asc(applications.id))
          .limit(REVIEW_SESSION_LIMIT),
        db
          .select({ value: count() })
          .from(applications)
          .innerJoin(candidates, joinCandidate)
          .innerJoin(jobs, joinJob)
          .leftJoin(jobStages, joinStage)
          .where(inStage),
        db
          .select({ job: jobs.title, stage: jobStages.name })
          .from(jobStages)
          .innerJoin(jobs, eq(jobs.id, jobStages.jobId))
          .where(
            and(
              eq(jobStages.workspaceId, actor.workspaceId),
              eq(jobStages.id, source.stageId),
              eq(jobStages.jobId, source.jobId),
              isNull(jobs.deletedAt),
              jobScopeSql(actor),
            ),
          )
          .limit(1),
      ]);
      return {
        ids: rows.map((row) => row.id),
        total: matched?.value ?? 0,
        title: stage ? `${stage.job} · ${stage.stage}` : null,
      };
    }
    case "today": {
      const manages = actorHasPermission(actor, "interviews:manage");
      if (!manages && !actorHasPermission(actor, "interviews:feedback")) {
        return { ids: [], total: 0, title: null };
      }
      const today = resolveWindow(1, await getWorkspaceTimeZone(actor.workspaceId), new Date());
      const rows = await db
        .select({ id: interviews.applicationId })
        .from(interviews)
        .innerJoin(applications, eq(applications.id, interviews.applicationId))
        .innerJoin(candidates, joinCandidate)
        .innerJoin(jobs, joinJob)
        .where(
          and(
            visibleApplications(actor),
            eq(interviews.workspaceId, actor.workspaceId),
            gte(interviews.scheduledAt, today.from),
            lt(interviews.scheduledAt, today.to),
            ne(interviews.status, "canceled"),
            manages ? undefined : interviewIsMineSql(actor.userId),
          ),
        )
        .orderBy(asc(interviews.scheduledAt), asc(interviews.id));
      const ids = [...new Set(rows.map((row) => row.id))];
      return { ids: ids.slice(0, REVIEW_SESSION_LIMIT), total: ids.length, title: null };
    }
  }
}

/**
 * The people of a session, fixed when it starts. Ids outside the actor's
 * workspace or job scope are dropped, wherever they came from.
 */
export async function loadReviewSnapshot(
  actor: WorkspaceSearchActor,
  source: ReviewSource,
): Promise<{ items: ReviewItem[]; total: number; title: string | null }> {
  if (!actorHasPermission(actor, "candidates:view")) return { items: [], total: 0, title: null };
  const { ids, total, title } = await resolveSourceIds(actor, source);
  if (ids.length === 0) return { items: [], total: 0, title };
  const rows = await db
    .select({
      applicationId: applications.id,
      candidateId: applications.candidateId,
      stageId: applications.currentStageId,
      status: applications.status,
    })
    .from(applications)
    .innerJoin(candidates, joinCandidate)
    .innerJoin(jobs, joinJob)
    .where(and(visibleApplications(actor), inArray(applications.id, ids)));
  const byId = new Map(rows.map((row) => [row.applicationId, row]));
  const items = ids.flatMap((id) => byId.get(id) ?? []);
  return {
    items,
    // A list of ids counts only what the viewer may see.
    total: source.kind === "ids" ? items.length : total,
    title,
  };
}
