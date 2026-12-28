import "server-only";

/** The real records a test can stand on, as the viewer may open them. */
import { and, asc, desc, eq, isNull } from "drizzle-orm";

import { applications, candidates, candidateTags, db, jobs, jobStages } from "@harly/db";

import {
  actorHasPermission,
  candidateScopeSql,
  jobScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";

import { TRIGGER_ENTRIES } from "../catalog/generated/triggers";
import type { Trigger } from "../schema";

/**
 * Pick a realistic sample to dry-run against: the workspace's most recently
 * updated candidate, resolved to their latest application. A chosen candidate,
 * and the application, must be inside the viewer's role scope.
 */
export async function resolveSample(actor: WorkspaceSearchActor, candidateId?: string) {
  if (!actorHasPermission(actor, "candidates:view")) return null;
  const { workspaceId } = actor;
  const [chosen] = await db
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
        candidateScopeSql(actor, candidates.id),
        candidateId ? eq(candidates.id, candidateId) : undefined,
      ),
    )
    .orderBy(desc(candidates.updatedAt))
    .limit(1);
  if (!chosen) return null;
  const candId = chosen.id;

  // Latest application for this candidate, to load full context.
  const [app] = await db
    .select({ id: applications.id, jobId: applications.jobId })
    .from(applications)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, applications.candidateId),
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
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
        eq(applications.candidateId, candId),
        jobScopeSql(actor),
      ),
    )
    .orderBy(desc(applications.updatedAt))
    .limit(1);

  return {
    candidateId: candId,
    applicationId: app?.id ?? null,
    jobId: app?.jobId ?? null,
  };
}

export type CandidateSample = NonNullable<Awaited<ReturnType<typeof resolveSample>>>;

/** The event this trigger would have sent about the sample; null when it is gone. */
export async function candidatePayload(
  actor: WorkspaceSearchActor,
  sample: CandidateSample,
  trigger: Trigger,
): Promise<Record<string, unknown> | null> {
  const { workspaceId } = actor;
  const [candidate] = await db
    .select({
      id: candidates.id,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      email: candidates.email,
    })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, workspaceId),
        eq(candidates.id, sample.candidateId),
        isNull(candidates.deletedAt),
      ),
    )
    .limit(1);
  if (!candidate) return null;

  const [application] = sample.applicationId
    ? await db
        .select({
          id: applications.id,
          candidateId: applications.candidateId,
          jobId: applications.jobId,
          source: applications.source,
          status: applications.status,
          currentStageId: applications.currentStageId,
          stageName: jobStages.name,
          jobTitle: jobs.title,
        })
        .from(applications)
        .leftJoin(jobStages, eq(jobStages.id, applications.currentStageId))
        .leftJoin(jobs, eq(jobs.id, applications.jobId))
        .where(
          and(
            eq(applications.workspaceId, workspaceId),
            eq(applications.id, sample.applicationId),
          ),
        )
        .limit(1)
    : [];

  // Triggers with their own event shape; the others share the one below.
  const sampleOf = TRIGGER_ENTRIES.get(trigger.event)?.sample;
  if (sampleOf) {
    const tags = await db
      .select({ id: candidateTags.id, label: candidateTags.label })
      .from(candidateTags)
      .where(
        and(
          eq(candidateTags.workspaceId, workspaceId),
          eq(candidateTags.candidateId, candidate.id),
        ),
      )
      .orderBy(asc(candidateTags.createdAt), asc(candidateTags.id));
    return {
      event: trigger.event,
      workspaceId: workspaceId,
      ...sampleOf({
        candidateId: candidate.id,
        applicationId: application?.id ?? null,
        jobId: application?.jobId ?? null,
        jobTitle: application?.jobTitle ?? null,
        actorUserId: actor.userId,
        tags,
        filter: trigger.filter ?? {},
      }),
    };
  }

  const payload: Record<string, unknown> = {
    event: trigger.event,
    workspaceId: workspaceId,
    candidateId: candidate.id,
    candidate: {
      id: candidate.id,
      firstName: candidate.firstName,
      lastName: candidate.lastName,
      email: candidate.email,
    },
  };
  if (application) {
    payload.applicationId = application.id;
    payload.jobId = application.jobId;
    payload.application = {
      id: application.id,
      candidateId: application.candidateId,
      jobId: application.jobId,
      source: application.source,
      status: application.status,
      currentStageId: application.currentStageId,
    };
    if (application.stageName) {
      payload.toStageId = application.currentStageId;
      payload.toStageName = application.stageName;
      payload.toStage = {
        id: application.currentStageId,
        name: application.stageName,
      };
    }
    payload.job = { id: application.jobId, title: application.jobTitle };
  }
  return payload;
}
