import "server-only";

import { getTranslations } from "@/i18n/server";
import { inArray } from "drizzle-orm";

import { db, emailOutbox } from "@harly/db";

import { createLogger } from "@/lib/logger";
import { emailDeliveryWarning } from "@/lib/email/delivery-warning";
import { withDeliveryBudget } from "@/lib/email/delivery-budget";
import {
  enqueueEmailOutbox,
  processEmailOutbox,
} from "@/lib/email/outbox-processor";

const log = createLogger("pipeline-emails");

export type PipelineEmail = (
  | {
      type: "stage";
      applicationId: string;
      candidateEmail: string;
      candidateName: string;
      jobTitle: string;
      stageName: string;
      workspaceName: string;
    }
  | {
      type: "rejected";
      applicationId: string;
      candidateEmail: string;
      candidateName: string;
      jobTitle: string;
      workspaceName: string;
      /**
       * Template chosen in RejectDialog: an email_templates id, `null` for
       * Harly's built-in rejection email. Omitted means the workspace's active
       * rejection template (the behavior before the choice existed).
       */
      templateId?: string | null;
    }
) & {
  /**
   * Hold the email until then, so the recruiter can still change their mind. It
   * stays pending (and cancellable) until this time.
   */
  sendAt?: Date;
  /**
   * The stage the email announces. The delivery compares this id with the
   * application's stage at send time, so a stage rename never makes a still-true
   * email look out of date.
   */
  stageId: string;
  /**
   * Durable id of the change this email announces: the `application_stage_history`
   * row for a stage move, or a fresh id when the change wrote no history row.
   * It is the outbox dedupe key, so a retry of the same change reuses one email
   * and a repeat of an identical move sends a new one.
   */
  eventId: string;
};

export type PipelineEmailSummary = {
  /** Outbox rows created for this stage change. */
  queued: number;
  /** Rows the provider accepted during this call. `null` when that is not known yet. */
  sent: number | null;
  /** Rows that ended in a terminal failure, or could not be queued at all. */
  failed: number;
  /** Non-blocking copy for the recruiter; undefined when every email was sent. */
  emailWarning?: string;
};

/** The outbox row of one pipeline email, without delivering it. */
export function enqueuePipelineEmail(
  workspaceId: string,
  email: PipelineEmail,
  actorId?: string,
  options: { database?: typeof db; resend?: boolean } = {},
): Promise<string> {
  return enqueueEmailOutbox(
    workspaceId,
    email.type === "stage" ? "pipeline.stage" : "pipeline.rejected",
    {
      candidateEmail: email.candidateEmail,
      candidateName: email.candidateName,
      applicationId: email.applicationId,
      jobTitle: email.jobTitle,
      stageId: email.stageId,
      stageName: email.type === "stage" ? email.stageName : undefined,
      workspaceName: email.workspaceName,
      type: email.type,
      ...(email.type === "rejected" && email.templateId !== undefined
        ? { templateId: email.templateId }
        : {}),
    },
    `pipeline:${email.eventId}`,
    actorId,
    options.database,
    email.sendAt || options.resend
      ? { sendAt: email.sendAt, resetTerminal: options.resend }
      : undefined,
  );
}

/**
 * Enqueue and attempt delivery of candidate-facing pipeline emails, waiting at
 * most `DELIVERY_BUDGET_MS` inline. The stage change is already committed when
 * this runs, so it never throws: a queueing or delivery problem is logged and
 * returned as an accurate `emailWarning` for the recruiter.
 */
export async function sendPipelineEmails(
  workspaceId: string,
  emails: readonly PipelineEmail[],
  actorId?: string,
  options: {
    database?: typeof db;
    /** A person asked for this email: a row that ended cancelled or failed is sent again. */
    resend?: boolean;
  } = {},
): Promise<PipelineEmailSummary> {
  if (emails.length === 0) return { queued: 0, sent: 0, failed: 0 };
  const database = options.database ?? db;

  const t = await getTranslations("server.pipeline.emails");
  const ids: string[] = [];
  try {
    for (const email of emails) {
      ids.push(await enqueuePipelineEmail(workspaceId, email, actorId, options));
    }
  } catch (error) {
    log.error(error, "pipeline candidate email could not be queued");
    return {
      queued: ids.length,
      sent: ids.length === 0 ? 0 : null,
      failed: emails.length - ids.length,
      emailWarning: ids.length === 0 ? t("notQueued") : t("unconfirmed"),
    };
  }

  const unqueued = emails.length - ids.length;
  let processed;
  try {
    const outcome = await withDeliveryBudget(processEmailOutbox({ ids, workspaceId, ...(options.database ? { database: options.database } : {}) }));
    if (outcome.timedOut) {
      return { queued: ids.length, sent: null, failed: unqueued, emailWarning: t("slow") };
    }
    processed = outcome.value;
  } catch (error) {
    // The rows exist, so the outbox owns them now. Their state is unknown here.
    log.error(error, "pipeline candidate email processing failed after it was queued");
    return { queued: ids.length, sent: null, failed: unqueued, emailWarning: t("unconfirmed") };
  }

  try {
    const states = await database
      .select({ status: emailOutbox.status, sendAt: emailOutbox.sendAt })
      .from(emailOutbox)
      .where(inArray(emailOutbox.id, ids));
    const failed = states.filter((state) => state.status === "failed").length;
    return {
      queued: ids.length,
      sent: processed.sent,
      failed: failed + unqueued,
      emailWarning: emailDeliveryWarning(
        await getTranslations("server.emailDelivery"),
        (await getTranslations("labels.emailDelivery"))("candidateEmail"),
        states,
      ),
    };
  } catch (error) {
    log.error(error, "pipeline candidate email state could not be read");
    return { queued: ids.length, sent: null, failed: unqueued, emailWarning: t("unconfirmed") };
  }
}

