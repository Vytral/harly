import { createElement, type ReactElement } from "react";
import { z } from "zod";

import type { db } from "@harly/db";

import { resolveEmailLocale } from "@harly/config/email-locale";
import {
  CandidateRejected,
  candidateRejectedSubject,
  CandidateStageUpdate,
  candidateStageUpdateSubject,
  CustomTemplateEmail,
} from "@harly/emails";

import {
  renderActiveEmailTemplate,
  renderRejectionTemplateById,
} from "@/features/email-templates/data";
import { effectiveStageMode } from "@/features/comms/policy";
import { readCommsSettings } from "@/features/comms/settings";
import { stageLabel } from "@/features/pipeline/stage-label";
import { asCandidateSees } from "@/features/portal/rejection-visibility";
import { translatorFor } from "@/i18n/translator";
import type { sendWorkspaceEmail } from "@/lib/email";
import {
  greetingName,
  judgePipelineEmail,
  loadActorName,
  loadApplicationEmailState,
  type ApplicationEmailState,
} from "@/lib/email/application-email";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";

import { byCandidateEmail } from "./locale";
import { optional, required } from "./payload";
import {
  appBaseUrl,
  hasActiveCandidateRecipient,
  log,
  recordOutboundConversation,
} from "./shared";
import { defineOutboxKind } from "./define";

const payloadSchema = z.looseObject({
  candidateEmail: required("Missing candidateEmail in payload."),
  candidateName: optional(),
  applicationId: required("Missing applicationId in payload."),
  jobTitle: optional(),
  stageName: optional(),
  /** The stage the email announces, when the producer recorded its id. */
  stageId: optional<string | null>(),
  workspaceName: optional(),
  type: optional<"stage" | "rejected">(),
  /** Rejection only: chosen template id, `null` = built-in, absent = active. */
  templateId: optional<string | null>(),
  recipientLocale: optional<string | null>(),
});

function splitName(full: string): { first: string; last: string } {
  const parts = full.trim().split(/\s+/);
  if (parts.length === 0) return { first: "", last: "" };
  if (parts.length === 1) return { first: parts[0], last: "" };
  return { first: parts[0], last: parts.slice(1).join(" ") };
}

/** The parts of a queued payload the email is written from. */
export type PipelineEmailContent = {
  applicationId: string;
  type?: "stage" | "rejected";
  candidateName?: string;
  jobTitle?: string;
  stageName?: string;
  workspaceName?: string;
  templateId?: string | null;
  recipientLocale?: string | null;
};

/**
 * The subject and body of a stage update or rejection email, as delivery sends
 * it. The move preview calls it too, so it shows the same email.
 */
export async function composePipelineEmail(input: {
  workspaceId: string;
  /** Whose name the `sender_name` variable takes. */
  actorId: string | null;
  payload: PipelineEmailContent;
  application: Pick<ApplicationEmailState, "candidateStageName" | "companyName"> | null;
}): Promise<{ subject: string; react: ReactElement }> {
  const { workspaceId, payload, application } = input;
  const isStage = payload.type === "stage";
  const recipientLocale = resolveEmailLocale(payload.recipientLocale);
  // Default stage names read in the candidate's language, as on the dashboard; custom names stay as written.
  const stageName = stageLabel(
    application?.candidateStageName ?? payload.stageName ?? "",
    translatorFor(recipientLocale, "labels.pipeline.stages"),
  );

  const branding = await getWorkspaceEmailBranding(workspaceId);
  const { first, last } = splitName(payload.candidateName ?? "");
  const portalUrl = `${appBaseUrl()}/portal/applications/${payload.applicationId}`;
  const workspaceName = payload.workspaceName ?? application?.companyName ?? "";
  const templateType = isStage ? "stage_change" : "rejection";
  const templateValues = {
    candidate_first_name: first,
    candidate_last_name: last,
    candidate_full_name: payload.candidateName ?? "",
    job_title: payload.jobTitle ?? "",
    stage_name: isStage ? stageName : undefined,
    company_name: workspaceName,
    portal_link: portalUrl,
    sender_name: (await loadActorName(input.actorId)) ?? workspaceName,
  };

  // A rejection can name its template (RejectDialog). `null` asks for the
  // built-in email; an id that no longer exists falls back to the active one.
  const chosenTemplateId = !isStage ? payload.templateId : undefined;
  const chosen =
    typeof chosenTemplateId === "string"
      ? await renderRejectionTemplateById(
          workspaceId,
          chosenTemplateId,
          templateValues,
          recipientLocale,
        )
      : null;
  const custom =
    chosen ??
    (chosenTemplateId === null
      ? null
      : await renderActiveEmailTemplate(
          workspaceId,
          templateType,
          templateValues,
          recipientLocale,
        ));

  const subject = custom
    ? custom.subject
    : isStage
      ? candidateStageUpdateSubject({
          jobTitle: payload.jobTitle ?? "",
          stageName,
          locale: recipientLocale,
        })
      : candidateRejectedSubject({
          jobTitle: payload.jobTitle ?? "",
          companyName: workspaceName,
          locale: recipientLocale,
        });

  const brand = {
    companyName: workspaceName,
    companyLogoUrl: branding.logoUrl ?? undefined,
    hideBranding: branding.hideBranding,
    accentColor: branding.primaryColor ?? undefined,
    socialLinks: branding.socialLinks,
  };
  const react = custom
    ? createElement(CustomTemplateEmail, {
        ...brand,
        bodyHtml: custom.bodyHtml,
        locale: recipientLocale,
      })
    : isStage
      ? createElement(CandidateStageUpdate, {
          ...brand,
          candidateName: greetingName(payload.candidateName),
          jobTitle: payload.jobTitle ?? "",
          stageName,
          portalUrl,
          locale: recipientLocale,
        })
      : createElement(CandidateRejected, {
          ...brand,
          candidateName: greetingName(payload.candidateName),
          jobTitle: payload.jobTitle ?? "",
          portalUrl,
          locale: recipientLocale,
        });
  return { subject, react };
}

async function stageEmailsAreOff(
  workspaceId: string,
  stageId: string | null,
  database: typeof db,
) {
  const settings = await readCommsSettings(
    { workspaceId, stageIds: stageId ? [stageId] : [], userIds: [], candidateIds: [], jobIds: [] },
    database,
  );
  const stage = stageId ? settings.stageModes.get(stageId) : undefined;
  return (
    effectiveStageMode({
      stage: stage?.stage,
      job: stage?.job,
      workspace: settings.stageEmailPolicy,
    }) === "never"
  );
}

/** `payload.type`, not the kind, decides which of the two emails is written. */
export function definePipelineKind(
  kind: "pipeline.stage" | "pipeline.rejected",
) {
  return defineOutboxKind({
    kind,
    suppression: "transactional",
    localeRecipient: byCandidateEmail,
    payload: payloadSchema,
    async check({ row, fail, cancel }, payload) {
      if (
        !(await hasActiveCandidateRecipient(
          row.workspaceId,
          payload.candidateEmail,
        ))
      ) {
        return { done: await fail("The candidate is no longer active.") };
      }

      const isStage = payload.type === "stage";

      // The email is queued when the change happens and may be sent minutes or
      // hours later (retries, a deferred rejection). Only send it while it is still
      // true, and describe the stage as it is named for candidates now.
      let application = await loadApplicationEmailState(
        row.workspaceId,
        payload.applicationId,
      );
      // A stage update queued before a rejection the candidate has not heard about
      // still goes out: keeping it back would tell them something happened.
      if (isStage && application?.status === "rejected") {
        const [seen] = await asCandidateSees(row.workspaceId, [
          {
            id: payload.applicationId,
            status: application.status as string,
            currentStageId: application.stageId,
            updatedAt: new Date(),
          },
        ]);
        if (seen?.status === "active") {
          application = {
            ...application,
            status: "active",
            stageId: seen.currentStageId ?? application.stageId,
            // The stored stage is the rejected one: name it as it was queued.
            stageName: payload.stageName ?? "",
            candidateStageName: payload.stageName ?? "",
          };
        }
      }
      const verdict = judgePipelineEmail({
        type: isStage ? "stage" : "rejected",
        application,
        announced: { stageId: payload.stageId, stageName: payload.stageName },
      });
      if (!verdict.send) return { done: await cancel(verdict.note) };
      if (isStage && application && !application.showApplicationStatus) {
        return {
          done: await cancel(
            "Not sent: this workspace does not show application status to candidates.",
          ),
        };
      }
      return { data: { application } };
    },
    async deliver(
      { row, database, send, markSent, fail, cancel, candidateOptions },
      payload,
      { application },
    ) {
      const { subject: pipelineSubject, react } = await composePipelineEmail({
        workspaceId: row.workspaceId,
        actorId: row.actorId,
        payload,
        application,
      });

      const sendOptions = {
        to: payload.candidateEmail,
        subject: pipelineSubject,
        ...(await candidateOptions({
          email: payload.candidateEmail,
          applicationId: payload.applicationId,
        })),
      };
      // Asked here, the last moment before the provider: a rule set to "never"
      // while the email waited, or while it was being written, keeps it back.
      // The stage it announces decides, whatever became of the application.
      if (
        payload.type === "stage" &&
        (await stageEmailsAreOff(
          row.workspaceId,
          payload.stageId ?? application?.stageId ?? null,
          database,
        ))
      ) {
        return cancel("Not sent: stage update emails are set to never send.");
      }

      let delivered: Awaited<ReturnType<typeof sendWorkspaceEmail>> = false;
      try {
        delivered = await send({ ...sendOptions, react }, row.actorId);
      } catch (error) {
        log.error(error, "pipeline email render/send failed");
      }

      if (!delivered) {
        return fail("Email provider did not accept the pipeline email.");
      }

      await markSent(delivered);
      await recordOutboundConversation({
        workspaceId: row.workspaceId,
        toEmail: payload.candidateEmail,
        subject: pipelineSubject,
        outboxRowId: row.id,
        delivered,
        candidateId: application?.candidateId,
        applicationId: payload.applicationId,
      });
      return true;
    },
  });
}
