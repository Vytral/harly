import "server-only";

import { and, eq, inArray, or, sql } from "drizzle-orm";

import {
  applicationAnswers,
  applicationQuestions,
  applications,
  interviewFeedbackRequests,
  interviewSyncs,
  interviews,
  offerApprovals,
  offers,
  db,
} from "@harly/db";

import { cascade, excluded, handled, type CandidateLifecycle } from "./contract";
import { workspaceStorageKeyFromUrl } from "./storage-key";
import { keep, stringField } from "./values";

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
      anonymize: handled,
      erase: cascade("applications_candidate_id_candidates_id_fk"),
      export: handled,
    },
    application_answers: {
      merge: FOLLOWS,
      anonymize: handled,
      erase: cascade("application_answers_application_id_applications_id_fk"),
      export: handled,
    },
    application_stage_history: {
      merge: FOLLOWS,
      anonymize: excluded("stage ids and dates, kept for metrics"),
      erase: cascade("application_stage_history_application_id_applications_id_fk"),
      export: excluded("internal pipeline movements"),
    },
    interviews: {
      merge: handled,
      anonymize: handled,
      erase: cascade("interviews_candidate_id_candidates_id_fk"),
      export: excluded("internal record; the candidate's invitations are exported"),
    },
    interview_syncs: {
      merge: FOLLOWS,
      anonymize: handled,
      erase: cascade("interview_syncs_interview_id_interviews_id_fk"),
      export: excluded("calendar connector state"),
    },
    interview_participants: {
      merge: FOLLOWS,
      anonymize: excluded("teammate ids only"),
      erase: cascade("interview_participants_interview_id_interviews_id_fk"),
      export: excluded("names of teammates"),
    },
    interview_feedback_requests: {
      merge: FOLLOWS,
      anonymize: handled,
      erase: cascade("interview_feedback_requests_interview_id_interviews_id_fk"),
      export: excluded("requests between teammates"),
    },
    offers: {
      merge: handled,
      anonymize: handled,
      erase: cascade("offers_candidate_id_candidates_id_fk"),
      export: excluded("internal record; offers reach the candidate as documents and messages"),
    },
    offer_approvals: {
      merge: FOLLOWS,
      anonymize: handled,
      erase: cascade("offer_approvals_offer_id_offers_id_fk"),
      export: excluded("approvals between teammates"),
    },
  },
  storageKeys: {
    async anonymize({ executor, workspaceId, candidateId }) {
      const snapshots = await executor
        .select({ snapshot: applications.snapshot })
        .from(applications)
        .where(and(eq(applications.workspaceId, workspaceId), eq(applications.candidateId, candidateId)));
      return snapshots
        .flatMap((row) => [stringField(row.snapshot, "resumeUrl"), stringField(row.snapshot, "photoUrl")])
        .flatMap((url) => (url ? [workspaceStorageKeyFromUrl(workspaceId, url)] : []))
        .filter((key): key is string => Boolean(key));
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
  async anonymize({ tx, workspaceId, candidateId, applicationIds, records }) {
    if (applicationIds.length > 0) {
      await tx
        .update(applications)
        .set({
          coverLetter: null,
          rejectionNote: null,
          // Attribution (campaign, referrer host) describes the channel, not the
          // person, and source metrics need it.
          snapshot: sql`case when ${applications.snapshot} ? 'attribution'
            then jsonb_build_object('attribution', ${applications.snapshot}->'attribution')
            else '{}'::jsonb end`,
          // Not an update of the application: keep the date metrics read.
          updatedAt: keep(applications.updatedAt),
        })
        .where(inArray(applications.id, applicationIds));
      await tx
        .delete(applicationAnswers)
        .where(inArray(applicationAnswers.applicationId, applicationIds));
    }
    await tx
      .update(interviews)
      .set({
        title: null,
        location: null,
        notes: null,
        candidateMessage: null,
        rescheduleRequestNote: null,
        briefContent: null,
        updatedAt: keep(interviews.updatedAt),
      })
      .where(and(eq(interviews.workspaceId, workspaceId), eq(interviews.candidateId, candidateId)));
    const { interviewIds } = records;
    if (interviewIds.length > 0 || applicationIds.length > 0) {
      await tx
        .update(interviewFeedbackRequests)
        .set({ note: null, updatedAt: keep(interviewFeedbackRequests.updatedAt) })
        .where(
          and(
            eq(interviewFeedbackRequests.workspaceId, workspaceId),
            or(
              interviewIds.length > 0 ? inArray(interviewFeedbackRequests.interviewId, interviewIds) : undefined,
              applicationIds.length > 0
                ? inArray(interviewFeedbackRequests.applicationId, applicationIds)
                : undefined,
            ),
          ),
        );
    }
  },
  async anonymizeExtended({ tx, workspaceId, candidateId, records }) {
    const { interviewIds, offerIds } = records;
    if (interviewIds.length > 0) {
      await tx
        .update(interviewSyncs)
        .set({ lastError: null, updatedAt: keep(interviewSyncs.updatedAt) })
        .where(inArray(interviewSyncs.interviewId, interviewIds));
    }
    await tx
      .update(offers)
      .set({ notes: null, declineReason: null, updatedAt: keep(offers.updatedAt) })
      .where(and(eq(offers.workspaceId, workspaceId), eq(offers.candidateId, candidateId)));
    if (offerIds.length > 0) {
      await tx
        .update(offerApprovals)
        .set({ requestNote: null, decisionComment: null, updatedAt: keep(offerApprovals.updatedAt) })
        .where(inArray(offerApprovals.offerId, offerIds));
    }
  },
  async export({ workspaceId, applicationIds, applications: visible }) {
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
      applications: visible.map((application) => ({
        ...application,
        // Internal: the portal names a step by what it means, never by its id.
        currentStageId: undefined,
        answers: byApplication.get(application.id) ?? [],
      })),
    };
  },
};
