import "server-only";

import { and, desc, eq, isNull } from "drizzle-orm";

import {
  applicationStageHistory,
  applications,
  candidateFacingStageName,
  candidates,
  db,
  emailTemplates,
  jobStages,
  jobs,
  organization,
} from "@harly/db";

import { resolveEmailLocale } from "@harly/config/email-locale";
import { candidateStageUpdateSubject } from "@harly/emails";

import { renderActiveEmailTemplate } from "@/features/email-templates/data";
import { candidateEmailKind } from "@/features/applications/transitions";
import { parseStageEmailConfig } from "@/features/pipeline/stage-lifecycle";
import { sendPipelineEmails } from "@/features/pipeline/emails";
import { stageLabel } from "@/features/pipeline/stage-label";
import { translatorFor } from "@/i18n/translator";

/**
 * Why a stage update could not be sent afterwards:
 *  - `notFound`: no such application in this workspace;
 *  - `notCurrent`: the candidate is no longer where the move put them (moved
 *    again, rejected, hired), so the email would not be true any more;
 *  - `notAvailable`: the move was not a forward move into a stage that offers
 *    candidate emails, or the candidate has no email address.
 */
export type StageUpdateRefusal = "notFound" | "notCurrent" | "notAvailable";

export type StageUpdateResult =
  | { sent: true; emailWarning?: string }
  | { sent: false; reason: StageUpdateRefusal };

/**
 * Send the stage-update email for a move that already happened quietly (the
 * "Email candidate" action after a board drop). The email is keyed on the
 * stage-history row of that move, the same key a move that emailed from the
 * start would use, so asking twice (or after the move already emailed) never
 * sends a second copy.
 *
 * The same rules as a move that notifies: only a forward move into a stage
 * whose candidate emails are on, and only while the candidate is still in that
 * stage. Authorization is the caller's.
 */
export async function sendStageUpdateForLastMove(input: {
  workspaceId: string;
  applicationId: string;
  stageId: string;
  actorUserId: string;
  database?: typeof db;
}): Promise<StageUpdateResult> {
  const database = input.database ?? db;

  const [row] = await database
    .select({
      application: applications,
      candidateEmail: candidates.email,
      candidateFirstName: candidates.firstName,
      candidateLastName: candidates.lastName,
      jobTitle: jobs.title,
      workspaceName: organization.name,
    })
    .from(applications)
    .innerJoin(
      candidates,
      and(
        eq(candidates.workspaceId, input.workspaceId),
        eq(candidates.id, applications.candidateId),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      jobs,
      and(
        eq(jobs.workspaceId, input.workspaceId),
        eq(jobs.id, applications.jobId),
        isNull(jobs.deletedAt),
      ),
    )
    .innerJoin(organization, eq(organization.id, applications.workspaceId))
    .where(
      and(
        eq(applications.workspaceId, input.workspaceId),
        eq(applications.id, input.applicationId),
      ),
    )
    .limit(1);
  if (!row) return { sent: false, reason: "notFound" };

  if (
    row.application.status !== "active" ||
    row.application.currentStageId !== input.stageId
  ) {
    return { sent: false, reason: "notCurrent" };
  }

  const [move] = await database
    .select({
      id: applicationStageHistory.id,
      toStageId: applicationStageHistory.toStageId,
      fromStageId: applicationStageHistory.fromStageId,
    })
    .from(applicationStageHistory)
    .where(
      and(
        eq(applicationStageHistory.workspaceId, input.workspaceId),
        eq(applicationStageHistory.applicationId, input.applicationId),
      ),
    )
    .orderBy(desc(applicationStageHistory.createdAt), desc(applicationStageHistory.id))
    .limit(1);
  if (!move || move.toStageId !== input.stageId) {
    return { sent: false, reason: "notCurrent" };
  }

  const [toStage] = await database
    .select()
    .from(jobStages)
    .where(
      and(
        eq(jobStages.workspaceId, input.workspaceId),
        eq(jobStages.id, input.stageId),
        isNull(jobStages.archivedAt),
      ),
    )
    .limit(1);
  const [fromStage] = move.fromStageId
    ? await database
        .select({ order: jobStages.order })
        .from(jobStages)
        .where(
          and(
            eq(jobStages.workspaceId, input.workspaceId),
            eq(jobStages.id, move.fromStageId),
          ),
        )
        .limit(1)
    : [];
  if (!toStage || !row.candidateEmail) {
    return { sent: false, reason: "notAvailable" };
  }

  const kind = candidateEmailKind({
    previousStatus: "active",
    nextStatus: "active",
    fromStageOrder: fromStage?.order ?? null,
    toStageOrder: toStage.order,
    toStageCandidateUpdatesEnabled: (
      parseStageEmailConfig(toStage.emailConfig) ?? { candidateUpdatesEnabled: true }
    ).candidateUpdatesEnabled,
    notifyCandidate: true,
  });
  if (kind !== "stage") return { sent: false, reason: "notAvailable" };

  const summary = await sendPipelineEmails(
    input.workspaceId,
    [
      {
        type: "stage",
        applicationId: row.application.id,
        stageId: toStage.id,
        eventId: move.id,
        candidateEmail: row.candidateEmail,
        candidateName: `${row.candidateFirstName} ${row.candidateLastName}`,
        jobTitle: row.jobTitle,
        workspaceName: row.workspaceName,
        stageName: candidateFacingStageName(toStage),
      },
    ],
    input.actorUserId,
    { database },
  );
  return { sent: true, emailWarning: summary.emailWarning };
}

export type StageUpdatePreview = {
  /** The subject the candidate would see, in their email language. */
  subject: string;
  /** Name of the workspace's custom "stage change" template, or null for Harly's built-in email. */
  templateName: string | null;
};

/**
 * What the stage-update email for this application and stage would look like,
 * so the recruiter sees the subject and template before choosing to send it.
 * Authorization is the caller's.
 */
export async function previewStageUpdateEmail(input: {
  workspaceId: string;
  applicationId: string;
  stageId: string;
}): Promise<StageUpdatePreview | null> {
  const [row] = await db
    .select({
      candidateFirstName: candidates.firstName,
      candidateLastName: candidates.lastName,
      preferredEmailLocale: candidates.preferredEmailLocale,
      jobTitle: jobs.title,
      workspaceName: organization.name,
    })
    .from(applications)
    .innerJoin(
      candidates,
      and(
        eq(candidates.workspaceId, input.workspaceId),
        eq(candidates.id, applications.candidateId),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      jobs,
      and(eq(jobs.workspaceId, input.workspaceId), eq(jobs.id, applications.jobId)),
    )
    .innerJoin(organization, eq(organization.id, applications.workspaceId))
    .where(
      and(
        eq(applications.workspaceId, input.workspaceId),
        eq(applications.id, input.applicationId),
      ),
    )
    .limit(1);
  const [stage] = await db
    .select()
    .from(jobStages)
    .where(
      and(
        eq(jobStages.workspaceId, input.workspaceId),
        eq(jobStages.id, input.stageId),
      ),
    )
    .limit(1);
  if (!row || !stage) return null;

  const locale = resolveEmailLocale(row.preferredEmailLocale);
  const stageName = stageLabel(
    candidateFacingStageName(stage),
    translatorFor(locale, "labels.pipeline.stages"),
  );
  const custom = await renderActiveEmailTemplate(
    input.workspaceId,
    "stage_change",
    {
      candidate_first_name: row.candidateFirstName,
      candidate_last_name: row.candidateLastName,
      candidate_full_name: `${row.candidateFirstName} ${row.candidateLastName}`,
      job_title: row.jobTitle,
      stage_name: stageName,
      company_name: row.workspaceName,
    },
    locale,
  );
  if (!custom) {
    return {
      subject: candidateStageUpdateSubject({ jobTitle: row.jobTitle, stageName, locale }),
      templateName: null,
    };
  }
  const [template] = await db
    .select({ name: emailTemplates.name })
    .from(emailTemplates)
    .where(
      and(
        eq(emailTemplates.workspaceId, input.workspaceId),
        eq(emailTemplates.type, "stage_change"),
        eq(emailTemplates.isActive, true),
      ),
    )
    .limit(1);
  return { subject: custom.subject, templateName: template?.name ?? null };
}
