import "server-only";

import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";

import {
  applicationStageHistory,
  applications,
  candidateFacingStageName,
  candidates,
  db,
  emailOutbox,
  emailTemplates,
  jobStages,
  jobs,
  organization,
} from "@harly/db";

import { resolveEmailLocale } from "@harly/config/email-locale";
import { candidateStageUpdateSubject } from "@harly/emails";

import { renderActiveEmailTemplate } from "@/features/email-templates/data";
import type { TransitionActor } from "@/features/applications/transitions";
import { decide, type Surface } from "@/features/comms/decide";
import { sendPipelineEmails } from "@/features/pipeline/emails";
import { stageLabel } from "@/features/pipeline/stage-label";
import { translatorFor } from "@/i18n/translator";

/**
 * Why a stage update could not be sent afterwards:
 *  - `notFound`: no such application in this workspace;
 *  - `notCurrent`: the candidate is no longer where the move put them (moved
 *    again, rejected, hired), so the email would not be true any more;
 *  - `notAvailable`: the move was not a forward move into a stage that offers
 *    candidate emails, or the candidate has no email address;
 *  - `stage_emails_disabled`: the rule in force for this stage is `never`.
 */
export type StageUpdateRefusal =
  | "notFound"
  | "notCurrent"
  | "notAvailable"
  | "stage_emails_disabled";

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
 * stage. In `automatic` mode it waits the grace period like any other; a
 * scheduled email the team cancelled is queued again. Authorization is the
 * caller's.
 */
export async function sendStageUpdateForLastMove(input: {
  workspaceId: string;
  applicationId: string;
  stageId: string;
  actorUserId: string;
  surface?: Surface;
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
  if (!toStage || !row.candidateEmail) {
    return { sent: false, reason: "notAvailable" };
  }

  const { candidate, mode } = await decide(
    {
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      surface: input.surface ?? "dashboard",
      choice: "send",
      event: {
        kind: "stage_move",
        applicationId: row.application.id,
        fromStageId: move.fromStageId,
        toStageId: toStage.id,
        fromStatus: "active",
      },
    },
    database,
  );
  const queued = candidate?.send ? candidate : candidate?.queue;
  if (!queued) {
    return {
      sent: false,
      reason:
        candidate && !candidate.send && candidate.reason === "policy_never"
          ? "stage_emails_disabled"
          : "notAvailable",
    };
  }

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
        ...(queued.sendAt ? { sendAt: queued.sendAt } : {}),
      },
    ],
    input.actorUserId,
    { database, resend: mode !== "legacy" },
  );
  return { sent: true, emailWarning: summary.emailWarning };
}

export type CancelScheduledEmailResult =
  | { cancelled: true }
  /** `tooLate`: a worker already has it, or it is no longer pending. */
  | { cancelled: false; reason: "notFound" | "tooLate" };

/**
 * Do not send a stage email that is still waiting. Takes the outbox row, or the
 * application for whatever is scheduled for it (a new move replaces the earlier
 * email, so there is at most one). The actor needs `candidates:move` on the
 * application. One conditional update, so it and the worker claiming the row
 * cannot both win.
 */
export async function cancelScheduledStageEmail(input: {
  workspaceId: string;
  actor: TransitionActor;
  target: { outboxId: string } | { applicationId: string };
  database?: typeof db;
}): Promise<CancelScheduledEmailResult> {
  const database = input.database ?? db;
  const applicationOf = sql<string>`${emailOutbox.payload}->>'applicationId'`;
  const scheduled = and(
    eq(emailOutbox.workspaceId, input.workspaceId),
    eq(emailOutbox.kind, "pipeline.stage"),
    isNotNull(emailOutbox.sendAt),
  );

  let applicationId: string;
  if ("applicationId" in input.target) {
    applicationId = input.target.applicationId;
  } else {
    const [row] = await database
      .select({ applicationId: applicationOf })
      .from(emailOutbox)
      .where(and(scheduled, eq(emailOutbox.id, input.target.outboxId)))
      .limit(1);
    if (!row) return { cancelled: false, reason: "notFound" };
    applicationId = row.applicationId;
  }
  await input.actor.authorize({ permission: "candidates:move", kind: "move", applicationId });

  const target = and(
    scheduled,
    sql`${applicationOf} = ${applicationId}`,
    "outboxId" in input.target ? eq(emailOutbox.id, input.target.outboxId) : undefined,
  );
  const cancelled = await database
    .update(emailOutbox)
    .set({
      status: "cancelled",
      lastError: CANCELLED_BY_TEAM_NOTE,
      nextRetryAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        target,
        eq(emailOutbox.status, "pending"),
        isNull(emailOutbox.providerMessageId),
        isNull(emailOutbox.sentAt),
      ),
    )
    .returning({ id: emailOutbox.id });
  if (cancelled.length > 0) return { cancelled: true };

  // Asking twice is not too late.
  const [existing] = await database
    .select({ status: emailOutbox.status, note: emailOutbox.lastError })
    .from(emailOutbox)
    .where(target)
    .orderBy(desc(emailOutbox.createdAt))
    .limit(1);
  if (!existing) return { cancelled: false, reason: "notFound" };
  return existing.status === "cancelled" && existing.note === CANCELLED_BY_TEAM_NOTE
    ? { cancelled: true }
    : { cancelled: false, reason: "tooLate" };
}

const CANCELLED_BY_TEAM_NOTE = "Cancelled by a teammate before it was sent.";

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
