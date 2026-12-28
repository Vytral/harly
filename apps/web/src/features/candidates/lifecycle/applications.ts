import {
  interviewFeedbackRequests,
  interviewParticipants,
  interviews,
  jobs,
  jobStages,
  offerApprovals,
  offers,
  applicationStageHistory,
  applications,
} from "@harly/db";
import "server-only";

import { and, asc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";

import { applicationAnswers, applicationQuestions, db, interviews } from "@harly/db";

import { tableSection } from "./access-section";
import { byRetention, cascade, excluded, handled, type CandidateLifecycle } from "./contract";

const FOLLOWS = excluded("has no candidate column: it moves with its application");

/**
 * Applications, and the interviews and offers that reference them by
 * (application, candidate, job).
 */
export const applicationsLifecycle: CandidateLifecycle = {
  domain: "applications",
  tables: {
    applications: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("applications_candidate_id_candidates_id_fk"),
      export: handled,
      accessExport: handled,
    },
    application_answers: {
      merge: FOLLOWS,
      anonymize: byRetention,
      erase: cascade("application_answers_application_id_applications_id_fk"),
      export: handled,
      accessExport: handled,
    },
    application_stage_history: {
      merge: FOLLOWS,
      anonymize: excluded("stage ids and dates, kept for metrics"),
      erase: cascade("application_stage_history_application_id_applications_id_fk"),
      export: excluded("internal pipeline movements"),
      accessExport: handled,
    },
    interviews: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("interviews_candidate_id_candidates_id_fk"),
      export: handled,
      accessExport: handled,
    },
    interview_syncs: {
      merge: FOLLOWS,
      anonymize: byRetention,
      erase: cascade("interview_syncs_interview_id_interviews_id_fk"),
      export: excluded("calendar connector state"),
      accessExport: excluded("calendar connector state; the interview itself is exported"),
    },
    interview_participants: {
      merge: FOLLOWS,
      anonymize: excluded("teammate ids only"),
      erase: cascade("interview_participants_interview_id_interviews_id_fk"),
      export: excluded("names of teammates"),
      accessExport: handled,
    },
    interview_feedback_requests: {
      merge: FOLLOWS,
      anonymize: byRetention,
      erase: cascade("interview_feedback_requests_interview_id_interviews_id_fk"),
      export: excluded("requests between teammates"),
      accessExport: handled,
    },
    offers: {
      merge: handled,
      anonymize: byRetention,
      erase: cascade("offers_candidate_id_candidates_id_fk"),
      export: excluded("internal record; offers reach the candidate as documents and messages"),
      accessExport: handled,
    },
    offer_approvals: {
      merge: FOLLOWS,
      anonymize: byRetention,
      erase: cascade("offer_approvals_offer_id_offers_id_fk"),
      export: excluded("approvals between teammates"),
      accessExport: handled,
    },
  },
  async merge({ tx, workspaceId, survivorId, duplicateId, now }) {
    // Applications and the records that reference them change candidate in one
    // statement: their composite foreign keys are checked at the end of it,
    // never in between.
    await tx.execute(sql`
      with moved_applications as (
        update applications set candidate_id = ${survivorId}, updated_at = ${now.toISOString()}
        where workspace_id = ${workspaceId} and candidate_id = ${duplicateId}
        returning id
      ), moved_offers as (
        update offers set candidate_id = ${survivorId}
        where workspace_id = ${workspaceId} and candidate_id = ${duplicateId}
        returning id
      ), moved_interviews as (
        update interviews set candidate_id = ${survivorId}
        where workspace_id = ${workspaceId} and candidate_id = ${duplicateId}
        returning id
      )
      select
        (select count(*) from moved_applications) as applications,
        (select count(*) from moved_offers) as offers,
        (select count(*) from moved_interviews) as interviews
    `);
  },
  async export({ workspaceId, candidateId, applicationIds, applications: visible }) {
    // Of the team's interview records, only what the candidate said themselves.
    const asked = await db
      .select({
        applicationId: interviews.applicationId,
        confirmedAt: interviews.candidateConfirmedAt,
        rescheduleRequestedAt: interviews.rescheduleRequestedAt,
        rescheduleRequestNote: interviews.rescheduleRequestNote,
      })
      .from(interviews)
      .where(
        and(
          eq(interviews.workspaceId, workspaceId),
          eq(interviews.candidateId, candidateId),
          or(isNotNull(interviews.candidateConfirmedAt), isNotNull(interviews.rescheduleRequestedAt)),
        ),
      )
      .orderBy(asc(interviews.createdAt), asc(interviews.id));
    const answers = applicationIds.length
      ? await db
          .select({
            applicationId: applicationAnswers.applicationId,
            label: applicationQuestions.label,
            type: applicationQuestions.type,
            askedAs: applicationAnswers.questionLabel,
            askedType: applicationAnswers.questionType,
            answer: applicationAnswers.answer,
          })
          .from(applicationAnswers)
          .innerJoin(applicationQuestions, eq(applicationQuestions.id, applicationAnswers.questionId))
          .where(
            and(
              eq(applicationAnswers.workspaceId, workspaceId),
              inArray(applicationAnswers.applicationId, applicationIds),
            ),
          )
          .orderBy(applicationQuestions.order)
      : [];
    const byApplication = new Map<string, Record<string, unknown>[]>();
    for (const answer of answers) {
      const list = byApplication.get(answer.applicationId) ?? [];
      list.push({
        label: answer.askedAs ?? answer.label,
        type: answer.askedType ?? answer.type,
        answer: answer.answer,
      });
      byApplication.set(answer.applicationId, list);
    }
    return {
      interviewResponses: asked,
      applications: visible.map((application) => ({
        ...application,
        // Internal: the portal names a step by what it means, never by its id.
        currentStageId: undefined,
        answers: byApplication.get(application.id) ?? [],
      })),
    };
  },
  accessExport(context) {
    const { workspaceId, candidateId, applicationIds } = context;
    const jobTitles = async (rows: Record<string, unknown>[]) => {
      const ids = rows.map((row) => row.jobId as string);
      const found = await db
        .select({ id: jobs.id, title: jobs.title })
        .from(jobs)
        .where(and(eq(jobs.workspaceId, workspaceId), inArray(jobs.id, ids)));
      const titles = new Map(found.map((job) => [job.id, job.title]));
      return new Map(rows.map((row) => [String(row.id), { jobTitle: titles.get(row.jobId as string) }]));
    };
    const stageNames = async (rows: Record<string, unknown>[]) => {
      const ids = rows.flatMap((row) => [row.fromStageId, row.toStageId]).filter(Boolean) as string[];
      const found = ids.length
        ? await db
            .select({ id: jobStages.id, name: jobStages.name })
            .from(jobStages)
            .where(and(eq(jobStages.workspaceId, workspaceId), inArray(jobStages.id, ids)))
        : [];
      const names = new Map(found.map((stage) => [stage.id, stage.name]));
      return new Map(
        rows.map((row) => [
          String(row.id),
          { fromStage: names.get(row.fromStageId as string), toStage: names.get(row.toStageId as string) },
        ]),
      );
    };
    const theirInterviews = db
      .select({ id: interviews.id })
      .from(interviews)
      .where(and(eq(interviews.workspaceId, workspaceId), eq(interviews.candidateId, candidateId)));
    const theirOffers = db
      .select({ id: offers.id })
      .from(offers)
      .where(and(eq(offers.workspaceId, workspaceId), eq(offers.candidateId, candidateId)));
    return [
      tableSection(context, "applications", {
        table: applications,
        where: and(eq(applications.workspaceId, workspaceId), eq(applications.candidateId, candidateId)),
        flags: { columns: {}, of: (row) => (context.heldApplicationIds.has(String(row.id)) ? ["held_rejection"] : []) },
        extend: jobTitles,
      }),
      tableSection(context, "answers", {
          table: applicationAnswers,
          where: and(eq(applicationAnswers.workspaceId, workspaceId), inArray(applicationAnswers.applicationId, applicationIds)),
          async extend(rows) {
            const ids = rows.map((row) => row.questionId as string);
            const found = await db
              .select({ id: applicationQuestions.id, label: applicationQuestions.label })
              .from(applicationQuestions)
              .where(inArray(applicationQuestions.id, ids));
            const labels = new Map(found.map((question) => [question.id, question.label]));
            return new Map(
              rows.map((row) => [String(row.id), { question: row.questionLabel ?? labels.get(row.questionId as string) }]),
            );
          },
        }),
      tableSection(context, "stageHistory", {
        table: applicationStageHistory,
        where: and(eq(applicationStageHistory.workspaceId, workspaceId), inArray(applicationStageHistory.applicationId, applicationIds)),
        extend: stageNames,
      }),
      tableSection(context, "interviews", {
        table: interviews,
        where: and(eq(interviews.workspaceId, workspaceId), eq(interviews.candidateId, candidateId)),
        extend: jobTitles,
      }),
      tableSection(context, "interviewPanel", {
        table: interviewParticipants,
        where: and(eq(interviewParticipants.workspaceId, workspaceId), inArray(interviewParticipants.interviewId, theirInterviews)),
      }),
      tableSection(context, "feedbackRequests", {
        table: interviewFeedbackRequests,
        where: and(eq(interviewFeedbackRequests.workspaceId, workspaceId), inArray(interviewFeedbackRequests.interviewId, theirInterviews)),
      }),
      tableSection(context, "offers", {
        table: offers,
        where: and(eq(offers.workspaceId, workspaceId), eq(offers.candidateId, candidateId)),
        extend: jobTitles,
      }),
      tableSection(context, "offerApprovals", {
        table: offerApprovals,
        where: and(eq(offerApprovals.workspaceId, workspaceId), inArray(offerApprovals.offerId, theirOffers)),
      }),
    ];
  },
};
