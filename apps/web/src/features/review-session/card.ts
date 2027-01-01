import "server-only";

import { shownSourceSql } from "@/features/applications/imported";
import { and, asc, desc, eq, gt, inArray, isNull, ne, or } from "drizzle-orm";

import {
  activityEvents,
  aiEvaluations,
  applicationAnswers,
  applicationQuestions,
  applications,
  candidateFiles,
  candidates,
  candidateTags,
  db,
  effectiveStageKind,
  interviews,
  isTerminalStageKind,
  jobs,
  jobStages,
  offers,
  scorecards,
  user,
  workspaceSettings,
} from "@harly/db";

import { effectiveStageMode, resolveStageEmail, type StageEmailSetting } from "@/features/comms/policy";
import { hiddenScoreApplicationIds } from "@/features/evaluations/blind";
import { loadScoreFacts } from "@/features/evaluations/score-facts";
import { shareableEvaluationText } from "@/features/evaluations/shareable-text";
import { parseStageEmailConfig } from "@/features/pipeline/stage-lifecycle";
import { rejectionReasonLabels } from "@/features/rejection-reasons/data";
import { rejectionReasonLabel } from "@/features/rejection-reasons/shared";
import { getWorkspaceTimeZone } from "@/features/reports/canonical";
import { resolveWindow } from "@/features/reports/window";
import {
  actorHasPermission,
  jobScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";
import { operationPermission } from "@/features/workspaces/operation-permissions";
import { candidateAvatarFallbackSrcs } from "@/lib/candidate-avatar";
import { getWorkspaceGravatarEnabled } from "@/lib/gravatar";

import type { ReviewCard, ReviewStage } from "./shared";

/**
 * What the stage email rule does with a move from this card, from the pure rule
 * `decide()` applies to facts the card already has: a hint for the switch. The
 * move itself asks `decide()`.
 */
function stageEmailHint(input: {
  stage: typeof jobStages.$inferSelect;
  from: { order: number };
  job: StageEmailSetting | null;
  workspace: StageEmailSetting | null;
  hasAddress: boolean;
  offered: boolean;
}) {
  const { stage } = input;
  const mode = effectiveStageMode({
    stage: stage.emailMode,
    job: input.job,
    workspace: input.workspace,
  });
  const verdict = resolveStageEmail({
    mode,
    surface: "dashboard",
    choice: "default",
    hasAddress: input.hasAddress,
    stageEnabled: parseStageEmailConfig(stage.emailConfig)?.candidateUpdatesEnabled ?? true,
    previousStatus: "active",
    fromOrder: input.from.order,
    toOrder: stage.order,
    offerPending: effectiveStageKind(stage) === "offer" && !input.offered,
  });
  return { off: mode === "never", automatic: verdict.send };
}

/** One application with its candidate, only inside the actor's workspace and job scope. */
export async function findReviewApplication(actor: WorkspaceSearchActor, applicationId: string) {
  if (!actorHasPermission(actor, "candidates:view")) return null;
  const [row] = await db
    .select({
      application: applications,
      shownSource: shownSourceSql(),
      candidate: candidates,
      jobTitle: jobs.title,
      jobEmailMode: jobs.stageEmailMode,
      workspaceEmailMode: workspaceSettings.stageEmailPolicy,
    })
    .from(applications)
    .innerJoin(
      candidates,
      and(eq(candidates.id, applications.candidateId), eq(candidates.workspaceId, actor.workspaceId)),
    )
    .innerJoin(jobs, and(eq(jobs.id, applications.jobId), eq(jobs.workspaceId, actor.workspaceId)))
    .leftJoin(workspaceSettings, eq(workspaceSettings.organizationId, applications.workspaceId))
    .where(
      and(
        eq(applications.workspaceId, actor.workspaceId),
        eq(applications.id, applicationId),
        isNull(candidates.deletedAt),
        isNull(jobs.deletedAt),
        jobScopeSql(actor),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Everything one person's card shows. Deliberately smaller than the profile
 * loader: a session asks for it once per person, two ahead.
 */
export async function loadReviewCard(
  actor: WorkspaceSearchActor,
  applicationId: string,
): Promise<ReviewCard | null> {
  const row = await findReviewApplication(actor, applicationId);
  if (!row) return null;
  const { application, candidate } = row;
  const workspaceId = actor.workspaceId;
  const evaluationHidden = (await hiddenScoreApplicationIds(actor, [application.id])).has(application.id);
  const facts = evaluationHidden
    ? undefined
    : (await loadScoreFacts(workspaceId, [application.id])).get(application.id);
  const today = resolveWindow(1, await getWorkspaceTimeZone(workspaceId), new Date());

  const [stageRows, answers, [file], tags, others, [mine], [evaluation], offerRows, upcoming, [change], gravatarEnabled] =
    await Promise.all([
      db
        .select()
        .from(jobStages)
        .where(
          and(
            eq(jobStages.workspaceId, workspaceId),
            eq(jobStages.jobId, application.jobId),
            // The open stages, plus the one they are in even if it was archived.
            or(isNull(jobStages.archivedAt), eq(jobStages.id, application.currentStageId)),
          ),
        )
        .orderBy(asc(jobStages.order)),
      db
        .select({
          id: applicationAnswers.id,
          asked: applicationAnswers.questionLabel,
          label: applicationQuestions.label,
          answer: applicationAnswers.answer,
        })
        .from(applicationAnswers)
        .innerJoin(applicationQuestions, eq(applicationQuestions.id, applicationAnswers.questionId))
        .where(
          and(
            eq(applicationAnswers.workspaceId, workspaceId),
            eq(applicationAnswers.applicationId, application.id),
          ),
        )
        .orderBy(asc(applicationQuestions.order)),
      db
        .select()
        .from(candidateFiles)
        .where(and(eq(candidateFiles.workspaceId, workspaceId), eq(candidateFiles.candidateId, candidate.id)))
        .orderBy(desc(candidateFiles.createdAt))
        .limit(1),
      db
        .select({ label: candidateTags.label })
        .from(candidateTags)
        .where(and(eq(candidateTags.workspaceId, workspaceId), eq(candidateTags.candidateId, candidate.id)))
        .orderBy(asc(candidateTags.label)),
      db
        .select({
          applicationId: applications.id,
          jobTitle: jobs.title,
          stageName: jobStages.name,
          status: applications.status,
          appliedAt: applications.appliedAt,
          reasonCode: applications.rejectionReasonCode,
        })
        .from(applications)
        .innerJoin(jobs, eq(jobs.id, applications.jobId))
        .innerJoin(jobStages, eq(jobStages.id, applications.currentStageId))
        .where(
          and(
            eq(applications.workspaceId, workspaceId),
            eq(applications.candidateId, candidate.id),
            ne(applications.id, application.id),
            isNull(jobs.deletedAt),
            jobScopeSql(actor),
          ),
        )
        .orderBy(desc(applications.appliedAt))
        .limit(10),
      // Only the viewer's own: other people's feedback stays on the profile,
      // behind the blind feedback rules.
      db
        .select({ rating: scorecards.rating, comment: scorecards.comment })
        .from(scorecards)
        .where(
          and(
            eq(scorecards.workspaceId, workspaceId),
            eq(scorecards.applicationId, application.id),
            eq(scorecards.authorId, actor.userId),
            isNull(scorecards.interviewId),
            eq(scorecards.stageId, application.currentStageId),
          ),
        )
        .limit(1),
      db
        .select({
          rubricId: aiEvaluations.rubricId,
          score: aiEvaluations.score,
          evidenceCoverage: aiEvaluations.evidenceCoverage,
          recommendation: aiEvaluations.recommendation,
          summary: aiEvaluations.summary,
        })
        .from(aiEvaluations)
        .where(
          and(
            eq(aiEvaluations.workspaceId, workspaceId),
            eq(aiEvaluations.applicationId, application.id),
          ),
        )
        .orderBy(desc(aiEvaluations.createdAt))
        .limit(1),
      db
        .select({ status: offers.status })
        .from(offers)
        .where(
          and(
            eq(offers.workspaceId, workspaceId),
            eq(offers.applicationId, application.id),
            inArray(offers.status, ["sent", "accepted"]),
          ),
        ),
      db
        .select({ scheduledAt: interviews.scheduledAt })
        .from(interviews)
        .where(
          and(
            eq(interviews.workspaceId, workspaceId),
            eq(interviews.applicationId, application.id),
            eq(interviews.status, "scheduled"),
            gt(interviews.scheduledAt, today.from),
          ),
        )
        .orderBy(asc(interviews.scheduledAt), asc(interviews.createdAt), asc(interviews.id)),
      db
        .select({ actorId: activityEvents.actorId, actorName: user.name, at: activityEvents.createdAt })
        .from(activityEvents)
        .leftJoin(user, eq(user.id, activityEvents.actorId))
        .where(
          and(
            eq(activityEvents.workspaceId, workspaceId),
            eq(activityEvents.entityType, "application"),
            eq(activityEvents.entityId, application.id),
            inArray(activityEvents.type, [
              "stage.changed",
              "application.rejected",
              "application.hired",
              "application.withdrawn",
              "application.reactivated",
            ]),
          ),
        )
        .orderBy(desc(activityEvents.createdAt))
        .limit(1),
      getWorkspaceGravatarEnabled(workspaceId),
    ]);

  const [shareable] = evaluation ? await shareableEvaluationText([evaluation], actor) : [];
  const current = stageRows.find((stage) => stage.id === application.currentStageId);
  if (!current) return null;
  const asStage = (stage: (typeof stageRows)[number]): ReviewStage => ({
    id: stage.id,
    name: stage.name,
    kind: effectiveStageKind(stage),
  });
  const moveTargets = stageRows.filter(
    (stage) =>
      stage.id !== current.id &&
      !isTerminalStageKind(effectiveStageKind(stage)),
  );
  const next = moveTargets.find((stage) => stage.order > current.order);
  const reasons = others.some((other) => other.status === "rejected" && other.reasonCode)
    ? await rejectionReasonLabels(workspaceId)
    : new Map<string, string>();
  const active = application.status === "active";
  const hasToday = upcoming.find((item) => item.scheduledAt >= today.from && item.scheduledAt < today.to);

  return {
    applicationId: application.id,
    candidateId: candidate.id,
    firstName: candidate.firstName,
    name: `${candidate.firstName} ${candidate.lastName}`.trim(),
    hasEmail: Boolean(candidate.email),
    headline: candidate.headline,
    location: candidate.address ?? candidate.location,
    avatarUrl: candidate.avatarUrl,
    avatarFallbackSrcs: candidateAvatarFallbackSrcs(candidate.email, candidate.githubUrl, { gravatarEnabled }),
    source: row.shownSource,
    tags: tags.map((tag) => tag.label),
    appliedAt: application.appliedAt.toISOString(),
    job: { id: application.jobId, title: row.jobTitle },
    stage: asStage(current),
    status: application.status,
    moveTargets: active ? moveTargets.map(asStage) : [],
    nextStage: active && next ? asStage(next) : null,
    answers: answers.map((item) => ({
      id: item.id,
      label: item.asked ?? item.label,
      answer: item.answer,
    })),
    coverLetter: application.coverLetter,
    resume: file ? { url: file.fileUrl, name: file.fileName, type: file.fileType } : null,
    parsed: file
      ? {
          summary: file.parsedSummary,
          skills: file.parsedSkills.slice(0, 20),
          experience: file.parsedExperience.slice(0, 8).map((entry) => ({
            title: entry.title,
            company: entry.company,
            period: entry.dateRange,
          })),
        }
      : null,
    history: others.map(({ reasonCode, appliedAt, ...other }) => ({
      ...other,
      appliedAt: appliedAt.toISOString(),
      reasonLabel: other.status === "rejected" ? rejectionReasonLabel(reasonCode, reasons) : null,
    })),
    myScorecard: mine ?? null,
    evaluation:
      !evaluationHidden && shareable && facts
        ? { ...facts, recommendation: shareable.recommendation, summary: shareable.summary }
        : null,
    evaluationHidden,
    moveEmail: Object.fromEntries(
      (active && actorHasPermission(actor, "candidates:move") ? moveTargets : []).map((stage) => [
        stage.id,
        stageEmailHint({
          stage,
          from: current,
          job: row.jobEmailMode,
          workspace: row.workspaceEmailMode,
          hasAddress: Boolean(candidate.email),
          offered: offerRows.length > 0,
        }),
      ]),
    ),
    hasSentOffer: offerRows.some((offer) => offer.status === "sent"),
    upcomingInterviews: upcoming.filter((item) => item.scheduledAt > new Date()).length,
    interviewToday: hasToday?.scheduledAt.toISOString() ?? null,
    lastChange: change
      ? { actorName: change.actorName, isMe: change.actorId === actor.userId, at: change.at.toISOString() }
      : null,
    can: {
      move: actorHasPermission(actor, "candidates:move"),
      reject: actorHasPermission(actor, "candidates:reject"),
      reactivate: actorHasPermission(actor, "candidates:edit"),
      score: actorHasPermission(actor, operationPermission("scorecard.submit")),
      task: actorHasPermission(actor, "tasks:write"),
    },
  };
}
