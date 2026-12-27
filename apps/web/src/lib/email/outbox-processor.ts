import { translatorFor } from "@/i18n/translator";
import { asCandidateSees, rejectionsHeldFromCandidate } from "@/features/portal/rejection-visibility";
import { interviewModeTitle, interviewTypeTitle } from "@/features/interviews/shared";
import { stageLabel } from "@/features/pipeline/stage-label";
import { and, eq, exists, inArray, isNull, sql } from "drizzle-orm";
import { createElement } from "react";
import { createHash, randomUUID } from "node:crypto";

import {
  activityEvents,
  applications,
  candidates,
  db,
  documentAssociations,
  documents,
  emailOutbox,
  interviews,
  offers,
  organization,
} from "@harly/db";
import { resolveEmailLocale } from "@harly/config/email-locale";
import {
  DeliveryOutcomeUnknownError,
  ApplicationReceivedCandidate,
  ApplicationReceivedRecruiter,
  applicationReceivedCandidateSubject,
  applicationReceivedRecruiterSubject,
  CandidateRejected,
  CandidateStageUpdate,
  candidateRejectedSubject,
  candidateStageUpdateSubject,
  CustomTemplateEmail,
  InterviewCanceled,
  PrivacyRequestReceived,
  privacyRequestReceivedSubject,
  buildIcsAttachment,
  interviewIcsUid,
  meetingUrl,
  interviewCanceledSubject,
  InterviewRescheduled,
  interviewRescheduledSubject,
  InterviewReminder,
  interviewReminderSubject,
  InterviewScheduled,
  interviewScheduledSubject,
  InterviewTeamNotice,
  interviewTeamNoticeSubject,
  type InterviewTeamNoticeAction,
  OfferExtended,
  offerExtendedSubject,
  OfferWithdrawn,
  offerWithdrawnSubject,
  SignatureInvitation,
  signatureInvitationSubject,
  SignatureNotice,
} from "@harly/emails";
import { buildNativeNotice, formatNoticeDate, type NativeNoticePayload } from "@/lib/esign/native/notice-content";

import {
  renderActiveEmailTemplate,
  renderRejectionTemplateById,
} from "@/features/email-templates/data";
import { isSampleEmailAddress } from "@/features/sample-data/constants";
import { sanitizeTemplateHtml } from "@/features/email-templates/template-html.server";
import { templateHtmlToPlainText } from "@/features/email-templates/plain-text";
import { sendWorkspaceEmail, type SendEmailOptions } from "@/lib/email";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";
import {
  greetingName,
  judgePipelineEmail,
  loadActorName,
  loadApplicationEmailState,
  loadTeamMemberEmailLocale,
} from "@/lib/email/application-email";
import { MAX_DELIVERY_ATTEMPTS, RETRY_DELAYS_MINUTES } from "@/lib/email/backoff";
import { sanitizeDeliveryError } from "@/lib/email/delivery-warning";
import { outboxMessageId } from "@/lib/email/message-id";
import { resolveCandidateReplyTo } from "@/lib/email/reply-to";
import {
  BULK_OUTBOX_KINDS,
  SUPPRESSIBLE_OUTBOX_KINDS,
  findBlockingSuppression,
  suppressionNote,
  suppressionScopeForKind,
} from "@/lib/email/suppression";
import { unsubscribeFooterHtml, unsubscribeHeaders } from "@/lib/email/unsubscribe-token";
import { notifyEmailDeliveryProblem } from "@/server/notify/inbox";
import {
  formatInterviewWhen,
  resolveInterviewTimeZone,
} from "@/lib/email/interview-time";
import { decryptSecret } from "@/lib/crypto";
import { insertCanonicalMessage } from "@/lib/mail/canonical";
import { createLogger } from "@/lib/logger";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { getPublicBoardLinks } from "@/lib/public-urls";
import { storage } from "@/lib/storage";
import {
  offerMatchesTerms,
  parseOfferTermsSnapshot,
  snapshotOfferTerms,
  type OfferTermsSnapshot,
} from "@/features/offers/core";
import {
  persistOfferEvent,
  publishOfferEvents,
  type PersistedOfferEvent,
} from "@/features/offers/events";

const log = createLogger("email-outbox");

/**
 * Total claims a row may receive. Every claim increments `attempts`, so a
 * payload that crashes the worker (or a worker that stalls mid-send) cannot
 * loop forever: once the cap is reached the row ends `failed` with `lastError`.
 */
const MAX_ATTEMPTS = MAX_DELIVERY_ATTEMPTS;
/** A `processing` lock older than this belongs to a stalled worker. */
const STALE_LOCK_SQL = sql.raw("interval '5 minutes'");
const RECORD_ACCEPTANCE_ATTEMPTS = 5;
/**
 * Writes that record the outcome of an accepted or unknown send. A dropped
 * connection usually clears within seconds; these retries cover that window.
 */
const BOOKKEEPING_ATTEMPTS = 6;
const BOOKKEEPING_MAX_DELAY_MS = 4_000;

/** Held on a row the provider accepted but whose success write never landed. */
const ACCEPTED_HELD_NOTE =
  "The provider accepted this email, but its delivery record could not be saved, so the row is held and was not sent again.";
/** Stored in `last_error` for an unknown SMTP outcome. Operators can match on this prefix. */
export const UNKNOWN_OUTCOME_PREFIX = "Delivery outcome unknown";
/** Held on a row whose SMTP outcome is unknown. Retrying is an explicit operator choice. */
const UNKNOWN_OUTCOME_NOTE =
  "Delivery outcome unknown: the mail server stopped responding after the message was handed over. It was not sent again. Check the sent folder before retrying from the Delivery log.";
/**
 * Stored on rows that were never sent because a recipient is sample data.
 * `cancelled` is an existing terminal status: the row is never claimed again,
 * and it carries no failure noise in the delivery log or the recruiter toast.
 */
export const SAMPLE_RECIPIENT_NOTE =
  "Not sent: the recipient is sample data. Sample data never receives email.";

function formatOfferDate(value: Date | null, locale: string): string | undefined {
  return value
    ? new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", day: "numeric" }).format(value)
    : undefined;
}

function formatOfferSalary(
  amount: number | null,
  currency: string | null,
  period: "annual" | "monthly" | null,
  locale: string,
): string | undefined {
  if (!amount) return undefined;
  let money: string;
  try {
    money = new Intl.NumberFormat(locale, {
      style: "currency",
      currency: currency || "USD",
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    money = `${amount.toLocaleString(locale)} ${currency ?? ""}`.trim();
  }
  const periodLabel = translatorFor(locale, "labels.emailOutbox.salaryPeriod")(
    period === "monthly" ? "monthly" : "annual",
  );
  return `${money} ${periodLabel}`;
}

type OutboxRow = typeof emailOutbox.$inferSelect;

export type ProcessResult = {
  processed: number;
  sent: number;
  failed: number;
  /** Rows deliberately not sent (sample recipients). Never retried. */
  skipped?: number;
  /** Claimed rows handed back because the deadline passed before they started. */
  deferred?: number;
};

export { outboxMessageId };

/**
 * Process pending/failed email_outbox rows. Delivery is at-most-once per row
 * in the common path: a row whose provider already accepted the email (has a
 * `providerMessageId` or `sentAt`) is never sent again, only finalized.
 */
export async function processEmailOutbox(opts?: {
  workspaceId?: string;
  limit?: number;
  ids?: string[];
  workerId?: string;
  /** Explicit database boundary for isolated workers and native signing. */
  database?: typeof db;
  /**
   * Wall-clock time (ms since epoch) after which no new row is started. Claimed
   * rows that were not started yet go back to the queue untouched.
   */
  deadlineAt?: number;
}): Promise<ProcessResult> {
  const database = opts?.database ?? db;
  const pastDeadline = () => opts?.deadlineAt !== undefined && Date.now() >= opts.deadlineAt;
  if (pastDeadline()) return { processed: 0, sent: 0, failed: 0, skipped: 0 };
  const workerId = opts?.workerId ?? randomUUID();
  const idsFilter = opts?.ids?.length
    ? sql`and "id" in (${sql.join(
        opts.ids.map((id) => sql`${id}`),
        sql`, `,
      )})`
    : sql``;
  const workspaceFilter = opts?.workspaceId
    ? sql`and "workspace_id" = ${opts.workspaceId}`
    : sql``;

  // A stalled claim that already used every attempt can never be retried
  // safely; end it as failed so the operator sees it in the delivery log.
  const abandoned = (await database.execute(sql`
    update "email_outbox"
    set "status" = 'failed',
        "last_error" = 'Delivery did not finish after ' || "attempts" || ' attempts; the email worker stopped before recording the result.',
        "next_retry_at" = null,
        "locked_at" = null,
        "locked_by" = null,
        "updated_at" = now()
    where "status" = 'processing'
      and "locked_at" < now() - ${STALE_LOCK_SQL}
      and "attempts" >= ${MAX_ATTEMPTS}
      ${idsFilter}
      ${workspaceFilter}
    returning "id", "workspace_id", "kind", "payload", "actor_id", "last_error"
  `)) as unknown as Array<{
    id: string;
    workspace_id: string;
    kind: string;
    payload: unknown;
    actor_id: string | null;
    last_error: string | null;
  }>;
  for (const row of abandoned ?? []) {
    await alertPermanentFailure({
      id: row.id,
      workspaceId: row.workspace_id,
      kind: row.kind,
      payload: row.payload,
      actorId: row.actor_id,
      lastError: row.last_error,
    });
  }

  const claimed = (await database.execute(sql`
    with candidates as (
      select "id"
      from "email_outbox"
      where (
        ("status" = 'pending'
          and ("next_retry_at" is null or "next_retry_at" <= now())
          and ("send_at" is null or "send_at" <= now()))
        or ("status" = 'processing'
          and "locked_at" < now() - ${STALE_LOCK_SQL}
          and "attempts" < ${MAX_ATTEMPTS})
      )
      ${idsFilter}
      ${workspaceFilter}
      order by "created_at"
      for update skip locked
      limit ${opts?.limit ?? 50}
    )
    update "email_outbox" as queue
    set "status" = 'processing',
        "locked_at" = now(),
        "locked_by" = ${workerId},
        "attempts" = queue."attempts" + 1,
        "updated_at" = now()
    from candidates
    where queue."id" = candidates."id"
    returning queue."id"
  `)) as unknown as Array<{ id: string }>;

  if (claimed.length === 0) return { processed: 0, sent: 0, failed: 0 };
  const rows = await database
    .select()
    .from(emailOutbox)
    .where(
      and(
        inArray(
          emailOutbox.id,
          claimed.map((row) => row.id),
        ),
        eq(emailOutbox.lockedBy, workerId),
      ),
    )
    .orderBy(emailOutbox.createdAt)
    .limit(opts?.limit ?? 50);

  let sent = 0;
  let failed = 0;
  let skipped = 0;
  let deferred = 0;
  for (const row of rows) {
    if (pastDeadline()) {
      await releaseUnstarted(row.id, workerId, database);
      deferred += 1;
      continue;
    }
    const ok = await deliverRow(row, database, workerId);
    if (ok === "skipped") skipped += 1;
    else if (ok) sent += 1;
    else failed += 1;
  }
  return {
    processed: rows.length - deferred,
    sent,
    failed,
    skipped,
    ...(deferred > 0 ? { deferred } : {}),
  };
}

/**
 * Hands back a claim that was never started. The attempt was not used, so the
 * claim's increment is undone and the row is eligible again at once.
 */
async function releaseUnstarted(id: string, workerId: string, database: typeof db) {
  await database
    .update(emailOutbox)
    .set({
      status: "pending",
      lockedAt: null,
      lockedBy: null,
      attempts: sql`greatest(${emailOutbox.attempts} - 1, 0)`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(emailOutbox.id, id),
        eq(emailOutbox.status, "processing"),
        eq(emailOutbox.lockedBy, workerId),
      ),
    );
}

type OutboxState = {
  status: string;
  lockedBy: string | null;
  sentAt: Date | null;
  providerMessageId: string | null;
};

async function readOutboxState(
  id: string,
  database: typeof db,
): Promise<OutboxState | null> {
  const [state] = await database
    .select({
      status: emailOutbox.status,
      lockedBy: emailOutbox.lockedBy,
      sentAt: emailOutbox.sentAt,
      providerMessageId: emailOutbox.providerMessageId,
    })
    .from(emailOutbox)
    .where(eq(emailOutbox.id, id))
    .limit(1);
  return state ?? null;
}

/** Terminal success. Safe to call repeatedly. */
async function finalizeAccepted(id: string, database: typeof db) {
  await database
    .update(emailOutbox)
    .set({
      status: "sent",
      sentAt: sql`coalesce(${emailOutbox.sentAt}, now())`,
      providerMessageId: sql`coalesce(${emailOutbox.providerMessageId}, ${outboxMessageId(id)})`,
      nextRetryAt: null,
      lockedAt: null,
      lockedBy: null,
      lastError: null,
    })
    .where(eq(emailOutbox.id, id));
}

/** Rows the provider accepted during this process. A later failure must never make them retryable. */
const acceptedInFlight = new Set<string>();
/** Rows whose SMTP outcome is unknown. They are settled as failed and never retried automatically. */
const unknownOutcomeInFlight = new Set<string>();

/**
 * Write one bookkeeping statement, retrying with a capped backoff. Returns
 * false when every attempt failed; the caller decides what that means.
 */
async function settleRow(
  id: string,
  values: Record<string, unknown>,
  database: typeof db,
  attempts: number = BOOKKEEPING_ATTEMPTS,
): Promise<boolean> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await database.update(emailOutbox).set(values).where(eq(emailOutbox.id, id));
      return true;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(250 * 2 ** attempt, BOOKKEEPING_MAX_DELAY_MS)),
        );
      }
    }
  }
  log.error({ error: lastError, outboxRowId: id }, "email_outbox bookkeeping failed after retries");
  return false;
}

/**
 * The provider accepted this row, so it is finalized and never retried. If the
 * success write keeps failing, the row is held as `failed` with the provider
 * Message-ID: no claim path picks `failed` rows, and retries and cancels refuse
 * rows that carry a provider id.
 */
async function settleAccepted(id: string, database: typeof db) {
  const finalized = await settleRow(
    id,
    {
      status: "sent",
      sentAt: sql`coalesce(${emailOutbox.sentAt}, now())`,
      providerMessageId: sql`coalesce(${emailOutbox.providerMessageId}, ${outboxMessageId(id)})`,
      nextRetryAt: null,
      lockedAt: null,
      lockedBy: null,
      lastError: null,
    },
    database,
  );
  if (finalized) return;
  // Best effort, and short: this runs inside a scheduler-bounded batch.
  await settleRow(
    id,
    {
      status: "failed",
      providerMessageId: sql`coalesce(${emailOutbox.providerMessageId}, ${outboxMessageId(id)})`,
      nextRetryAt: null,
      lockedAt: null,
      lockedBy: null,
      lastError: ACCEPTED_HELD_NOTE,
    },
    database,
    2,
  );
  log.error(
    { outboxRowId: id },
    "provider accepted email but its delivery record could not be saved; row held and not sent again",
  );
}

/**
 * Persist the provider's acceptance in its own statement, before any other
 * bookkeeping, so a later failure can never turn an accepted email back into
 * a retryable one.
 */
async function recordAcceptance(
  id: string,
  providerMessageId: string | undefined,
  database: typeof db,
) {
  const value = providerMessageId ?? outboxMessageId(id);
  let lastError: unknown;
  for (let attempt = 1; attempt <= RECORD_ACCEPTANCE_ATTEMPTS; attempt += 1) {
    try {
      await database
        .update(emailOutbox)
        .set({ providerMessageId: value })
        .where(eq(emailOutbox.id, id));
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** attempt));
    }
  }
  throw lastError;
}

/**
 * The only way outbox code sends. Records the provider acceptance immediately.
 * If that write keeps failing the error is logged and the caller continues:
 * `markSent` writes the same id again, and the next claim finds it either way.
 */
/**
 * Why the last send for a row returned `false` (no sender, or the provider's
 * sanitized error). `markFailed` appends it so the stored error says what
 * actually went wrong instead of a generic message.
 */
const sendFailureDetail = new Map<string, string>();

async function sendRecorded(
  row: OutboxRow,
  database: typeof db,
  options: SendEmailOptions,
  actorUserId?: string | null,
): Promise<Awaited<ReturnType<typeof sendWorkspaceEmail>>> {
  let delivered: Awaited<ReturnType<typeof sendWorkspaceEmail>>;
  try {
    sendFailureDetail.delete(row.id);
    delivered = await sendWorkspaceEmail(row.workspaceId, options, actorUserId, {
      rethrowUnknownOutcome: true,
      onFailure: (failure) => {
        sendFailureDetail.set(row.id, failure.detail);
      },
    });
  } catch (error) {
    if (!(error instanceof DeliveryOutcomeUnknownError)) throw error;
    // The message may already be with the recipient's mail server. Settle the
    // row now so no retry path can send it again.
    unknownOutcomeInFlight.add(row.id);
    log.error({ error, outboxRowId: row.id }, "email delivery outcome is unknown; not sent again automatically");
    await settleRow(
      row.id,
      {
        status: "failed",
        lastError: UNKNOWN_OUTCOME_NOTE,
        nextRetryAt: null,
        lockedAt: null,
        lockedBy: null,
      },
      database,
    );
    // Nothing will retry this one, so a person has to check it.
    await alertPermanentFailure({ ...row, lastError: UNKNOWN_OUTCOME_NOTE });
    return false;
  }
  if (delivered) {
    // Recorded before anything else can fail: from here on this row is accepted.
    acceptedInFlight.add(row.id);
    try {
      await recordAcceptance(row.id, delivered.messageId, database);
    } catch (error) {
      log.error(
        { error, outboxRowId: row.id },
        "provider accepted email but its message id could not be recorded",
      );
    }
  }
  return delivered;
}

/** Closes a row addressed to sample data. The provider is never called and the row is never claimed again. */
async function skipAsSampleRecipient(row: OutboxRow, database: typeof db): Promise<"skipped"> {
  await database
    .update(emailOutbox)
    .set({
      status: "cancelled",
      lastError: SAMPLE_RECIPIENT_NOTE,
      nextRetryAt: null,
      lockedAt: null,
      lockedBy: null,
    })
    .where(eq(emailOutbox.id, row.id));
  log.info({ outboxRowId: row.id, kind: row.kind }, "email skipped: sample recipient");
  return "skipped";
}

/**
 * Ends a row addressed to a suppressed address. It is a terminal failure so the
 * recruiter's warning and the delivery log both say the email did not go out,
 * and the sender is told in-app (a deferred or background send has no one
 * watching the screen).
 */
async function failSuppressed(
  row: OutboxRow,
  reason: Parameters<typeof suppressionNote>[0],
  database: typeof db,
): Promise<false> {
  await database
    .update(emailOutbox)
    .set({
      status: "failed",
      lastError: suppressionNote(reason),
      nextRetryAt: null,
      lockedAt: null,
      lockedBy: null,
    })
    .where(eq(emailOutbox.id, row.id));
  log.info({ outboxRowId: row.id, kind: row.kind, reason }, "email not sent: recipient is suppressed");
  await alertPermanentFailure({
    id: row.id,
    workspaceId: row.workspaceId,
    kind: row.kind,
    payload: row.payload,
    actorId: row.actorId,
    lastError: suppressionNote(reason),
  });
  return false;
}

/**
 * A row that is not a candidate email (a report, a signing code) fails
 * quietly. Every other terminal failure tells the sender and the admins.
 */
const SILENT_FAILURE_KINDS: ReadonlySet<string> = new Set([
  "report.scheduled",
  "application.received.recruiter",
  "native.signature.otp",
]);

async function alertPermanentFailure(row: {
  id: string;
  workspaceId: string;
  kind: string;
  payload: unknown;
  actorId: string | null;
  lastError: string | null;
}): Promise<void> {
  if (SILENT_FAILURE_KINDS.has(row.kind)) return;
  const [recipient] = payloadRecipientEmails({ payload: row.payload } as OutboxRow);
  await notifyEmailDeliveryProblem({
    workspaceId: row.workspaceId,
    outboxId: row.id,
    problem: "failed",
    recipientEmail: recipient ?? null,
    actorId: row.actorId,
    detail: row.lastError,
  });
}

/** Addresses readable from the payload alone. Offers resolve their candidate in `deliverOffer`. */
function payloadRecipientEmails(row: OutboxRow): string[] {
  const payload = (row.payload ?? {}) as Record<string, unknown>;
  return ["to", "candidateEmail", "recipientEmail"]
    .map((key) => payload[key])
    .filter((value): value is string => typeof value === "string" && value.trim() !== "");
}

async function deliverRow(
  row: OutboxRow,
  database: typeof db = db,
  workerId?: string,
): Promise<boolean | "skipped"> {
  try {
    return await deliverRowOnce(row, database, workerId);
  } finally {
    acceptedInFlight.delete(row.id);
    unknownOutcomeInFlight.delete(row.id);
  }
}

async function deliverRowOnce(
  row: OutboxRow,
  database: typeof db,
  workerId?: string,
): Promise<boolean | "skipped"> {
  try {
    const current = await readOutboxState(row.id, database);
    if (!current) return false;
    if (current.providerMessageId || current.sentAt) {
      // An earlier attempt already got the provider to accept this email.
      // Only the bookkeeping may run; the send must never repeat.
      acceptedInFlight.add(row.id);
      await settleAccepted(row.id, database);
      return true;
    }
    if (current.status !== "processing" || (workerId && current.lockedBy !== workerId)) {
      // Cancelled by an operator, or re-claimed by another worker.
      return false;
    }
    if (payloadRecipientEmails(row).some(isSampleEmailAddress)) {
      return skipAsSampleRecipient(row, database);
    }
    if (SUPPRESSIBLE_OUTBOX_KINDS.has(row.kind)) {
      const blocked = await findBlockingSuppression(
        row.workspaceId,
        payloadRecipientEmails(row),
        suppressionScopeForKind(row.kind),
      );
      if (blocked) return failSuppressed(row, blocked.reason, database);
    }
    switch (row.kind) {
      case "offer.extended":
        return await deliverOffer(row, database);
      case "application.received.candidate":
        return await deliverApplicationReceived(row, "candidate", database);
      case "application.received.recruiter":
        return await deliverApplicationReceived(row, "recruiter", database);
      case "pipeline.stage":
      case "pipeline.rejected":
        return await deliverPipelineEmail(row, database);
      case "interview.scheduled":
      case "interview.rescheduled":
      case "interview.canceled":
      case "interview.reminder":
        return await deliverInterviewEmail(row, database);
      case "interview.interviewer":
        return await deliverInterviewerEmail(row, database);
      case "offer.withdrawn":
        return await deliverOfferWithdrawn(row, database);
      case "offer.reminder":
        return await deliverOfferReminder(row, database);
      case "native.signature.invitation":
        return await deliverNativeSignatureInvitation(row, database);
      case "native.signature.notice":
        return await deliverNativeSignatureNotice(row, database);
      case "native.signature.otp":
        return await deliverNativeSignatureOtp(row, database);
      case "report.scheduled":
        return await deliverScheduledReport(row, database);
      case "automation.email":
        return await deliverAutomationEmail(row, database);
      case "candidate.bulk":
        return await deliverCandidateBulk(row, database);
      case "privacy.request.received":
        return await deliverPrivacyRequestReceived(row, database);
      default:
        log.warn({ kind: row.kind }, "unknown email_outbox kind");
        await database
          .update(emailOutbox)
          .set({
            status: "failed",
            lastError: `Unknown kind: ${row.kind}`,
            nextRetryAt: null,
            lockedAt: null,
            lockedBy: null,
          })
          .where(eq(emailOutbox.id, row.id));
        return false;
    }
  } catch (error) {
    log.error(error, "email_outbox delivery threw");
    if (acceptedInFlight.has(row.id)) {
      // Never a retry: the provider has the message.
      await settleAccepted(row.id, database);
      return true;
    }
    if (unknownOutcomeInFlight.has(row.id)) return false;
    if (await finalizeIfAccepted(row.id, database)) return true;
    await markFailed(
      row.id,
      error instanceof Error ? error.message : "delivery error",
      database,
    );
    return false;
  }
}

async function finalizeIfAccepted(id: string, database: typeof db): Promise<boolean> {
  const state = await readOutboxState(id, database);
  if (!state || (!state.providerMessageId && !state.sentAt)) return false;
  await finalizeAccepted(id, database);
  return true;
}

async function deliverAutomationEmail(row: OutboxRow, database: typeof db = db): Promise<boolean> {
  const payload = row.payload as {
    to?: string;
    subject?: string;
    bodyHtml?: string;
    candidateId?: string | null;
    companyName?: string;
    recipientLocale?: string | null;
  };
  if (!payload.to || !payload.subject || !payload.bodyHtml) {
    await markFailed(row.id, "Automation email payload is incomplete.", database);
    return false;
  }
  if (payload.candidateId && !(await hasActiveCandidateRecipientById(row.workspaceId, payload.candidateId))) {
    await markFailed(row.id, "The candidate is no longer active.", database);
    return false;
  }
  // Rows queued before the producer sanitized (or by any other producer) are
  // sanitized again here: this is the last step before HTML reaches a candidate.
  const bodyHtml = sanitizeTemplateHtml(payload.bodyHtml);
  const branding = await getWorkspaceEmailBranding(row.workspaceId);
  const delivered = await sendRecorded(row, database, {
    to: payload.to,
    subject: payload.subject,
    react: createElement(CustomTemplateEmail, {
      bodyHtml: `${bodyHtml}${unsubscribeFooterHtml({ workspaceId: row.workspaceId, email: payload.to, locale: payload.recipientLocale })}`,
      locale: payload.recipientLocale,
      companyName: payload.companyName || branding.name || "Harly",
      companyLogoUrl: branding.logoUrl ?? undefined,
      hideBranding: branding.hideBranding,
      accentColor: branding.primaryColor ?? undefined,
      socialLinks: branding.socialLinks,
    }),
    ...(await candidateDeliveryOptions(row, {
      email: payload.to,
      candidateId: payload.candidateId,
    })),
  }, row.actorId ?? undefined);
  if (!delivered) {
    await markFailed(row.id, "Email was not sent.", database);
    return false;
  }
  await markSent(row.id, delivered, database);
  await recordOutboundConversation({
    workspaceId: row.workspaceId,
    toEmail: payload.to,
    subject: payload.subject,
    delivered,
    textBody: templateHtmlToPlainText(bodyHtml),
    outboxRowId: row.id,
    candidateId: payload.candidateId,
  });
  return true;
}

/** Acknowledges a candidate's erasure request, so they know it reached the team. */
async function deliverPrivacyRequestReceived(row: OutboxRow, database: typeof db = db): Promise<boolean> {
  const payload = row.payload as {
    candidateEmail?: string;
    candidateName?: string;
    recipientLocale?: string | null;
  } | null;
  if (!payload?.candidateEmail) {
    await markFailed(row.id, "Missing candidateEmail in payload.", database);
    return false;
  }
  const candidateId = await findActiveCandidateIdByEmail(row.workspaceId, payload.candidateEmail);
  if (!candidateId) {
    await markFailed(row.id, "The candidate is no longer active.", database);
    return false;
  }
  const branding = await getWorkspaceEmailBranding(row.workspaceId);
  const recipientLocale = resolveEmailLocale(payload.recipientLocale);
  const subject = privacyRequestReceivedSubject({ companyName: branding.name, locale: recipientLocale });
  const delivered = await sendRecorded(
    row,
    database,
    {
      to: payload.candidateEmail,
      subject,
      react: createElement(PrivacyRequestReceived, {
        candidateName: greetingName(payload.candidateName),
        locale: recipientLocale,
        companyName: branding.name,
        companyLogoUrl: branding.logoUrl ?? undefined,
        hideBranding: branding.hideBranding,
        accentColor: branding.primaryColor ?? undefined,
        socialLinks: branding.socialLinks,
      }),
      ...(await candidateDeliveryOptions(row, { email: payload.candidateEmail, candidateId })),
    },
    row.actorId,
  );
  if (!delivered) {
    await markFailed(row.id, "Email provider did not accept the privacy request acknowledgement.", database);
    return false;
  }
  await markSent(row.id, delivered, database);
  await recordOutboundConversation({
    workspaceId: row.workspaceId,
    toEmail: payload.candidateEmail,
    subject,
    outboxRowId: row.id,
    delivered,
    candidateId,
  });
  return true;
}

/**
 * A message a recruiter composed for one or many candidates (bulk email). The
 * subject and body were filled in per candidate when the row was queued, so
 * this only wraps and sends them. The body is sanitized again here.
 */
async function deliverCandidateBulk(row: OutboxRow, database: typeof db = db): Promise<boolean> {
  const payload = row.payload as {
    candidateEmail?: string;
    candidateId?: string;
    applicationId?: string | null;
    subject?: string;
    bodyHtml?: string;
    recipientLocale?: string | null;
  } | null;
  if (!payload?.candidateEmail || !payload.subject || !payload.bodyHtml || !payload.candidateId) {
    await markFailed(row.id, "Bulk email payload is incomplete.", database);
    return false;
  }
  if (!(await hasActiveCandidateRecipientById(row.workspaceId, payload.candidateId))) {
    await markFailed(row.id, "The candidate is no longer active.", database);
    return false;
  }
  const bodyHtml = sanitizeTemplateHtml(payload.bodyHtml);
  const branding = await getWorkspaceEmailBranding(row.workspaceId);
  const delivered = await sendRecorded(
    row,
    database,
    {
      to: payload.candidateEmail,
      subject: payload.subject,
      react: createElement(CustomTemplateEmail, {
        bodyHtml: `${bodyHtml}${unsubscribeFooterHtml({ workspaceId: row.workspaceId, email: payload.candidateEmail, locale: payload.recipientLocale })}`,
        locale: resolveEmailLocale(payload.recipientLocale),
        companyName: branding.name || "Harly",
        companyLogoUrl: branding.logoUrl ?? undefined,
        hideBranding: branding.hideBranding,
        accentColor: branding.primaryColor ?? undefined,
        socialLinks: branding.socialLinks,
      }),
      ...(await candidateDeliveryOptions(row, {
        email: payload.candidateEmail,
        applicationId: payload.applicationId,
        candidateId: payload.candidateId,
      })),
    },
    row.actorId,
  );
  if (!delivered) {
    await markFailed(row.id, "Email was not sent.", database);
    return false;
  }
  await markSent(row.id, delivered, database);
  await recordOutboundConversation({
    workspaceId: row.workspaceId,
    toEmail: payload.candidateEmail,
    subject: payload.subject,
    delivered,
    textBody: templateHtmlToPlainText(bodyHtml),
    outboxRowId: row.id,
    candidateId: payload.candidateId,
    applicationId: payload.applicationId,
  });
  return true;
}

async function deliverScheduledReport(row: OutboxRow, database: typeof db = db): Promise<boolean> {
  const payload = row.payload as {
    to?: string;
    subject?: string;
    bodyHtml?: string;
    companyName?: string;
  };
  if (!payload.to || !payload.subject || !payload.bodyHtml) {
    await markFailed(row.id, "Scheduled report payload is incomplete.", database);
    return false;
  }
  const delivered = await sendRecorded(row, database, {
    to: payload.to,
    subject: payload.subject,
    react: createElement(CustomTemplateEmail, {
      bodyHtml: payload.bodyHtml,
      companyName: payload.companyName ?? "Harly",
    }),
    ...deliveryOptions(row),
  });
  if (!delivered) {
    await markFailed(row.id, "Email was not sent.", database);
    return false;
  }
  await markSent(row.id, delivered, database);
  return true;
}

function nativeBrandingProps(branding: Awaited<ReturnType<typeof getWorkspaceEmailBranding>>) {
  return {
    companyName: branding.name || "Harly",
    companyLogoUrl: branding.logoUrl ?? undefined,
    hideBranding: branding.hideBranding,
    accentColor: branding.primaryColor ?? undefined,
    socialLinks: branding.socialLinks,
  };
}

async function deliverNativeSignatureInvitation(row: OutboxRow, database: typeof db = db): Promise<boolean> {
  const payload = row.payload as {
    token?: { ciphertext: string; iv: string; tag: string };
    recipientEmail?: string;
    recipientName?: string;
    documentName?: string;
    subject?: string;
    message?: string;
    expiresAt?: string;
    senderName?: string;
    signerOrder?: number;
    signerCount?: number;
    reminder?: boolean;
  } | null;
  if (!payload?.token || !payload.recipientEmail || !payload.documentName) {
    await markFailed(row.id, "Invalid native signature invitation payload.", database);
    return false;
  }
  const token = decryptSecret(payload.token);
  const link = `${appBaseUrl()}/sign/${token}`;
  const branding = await getWorkspaceEmailBranding(row.workspaceId);
  const brand = nativeBrandingProps(branding);
  const reminder = payload.reminder === true;
  const delivered = await sendRecorded(
    row,
    database,
    {
      to: payload.recipientEmail,
      subject: reminder
        ? signatureInvitationSubject({ companyName: brand.companyName, documentName: payload.documentName, reminder: true })
        : payload.subject || signatureInvitationSubject({ companyName: brand.companyName, documentName: payload.documentName }),
      react: createElement(SignatureInvitation, {
        ...brand,
        recipientName: payload.recipientName ?? "there",
        documentName: payload.documentName,
        requestedBy: payload.senderName,
        message: reminder ? undefined : payload.message,
        expiresOn: payload.expiresAt ? formatNoticeDate(payload.expiresAt) || payload.expiresAt : "the date shown on the signing page",
        signerPosition: payload.signerOrder && payload.signerCount ? { order: payload.signerOrder, total: payload.signerCount } : undefined,
        signUrl: link,
        reminder,
      }),
      ...deliveryOptions(row),
    },
    row.actorId,
  );
  if (!delivered) { await markFailed(row.id, "Email provider did not accept the native signature invitation.", database); return false; }
  await markSent(row.id, delivered, database);
  return true;
}

async function deliverNativeSignatureNotice(row: OutboxRow, database: typeof db = db): Promise<boolean> {
  const payload = row.payload as (NativeNoticePayload & { token?: { ciphertext: string; iv: string; tag: string } }) | null;
  if (!payload?.recipientEmail || !payload.event || !payload.documentName) {
    await markFailed(row.id, "Invalid native signature notice payload.", database);
    return false;
  }
  const branding = await getWorkspaceEmailBranding(row.workspaceId);
  const brand = nativeBrandingProps(branding);
  const content = buildNativeNotice(payload, brand.companyName);
  let cta: { label: string; url: string } | undefined;
  if (content.cta) {
    if (payload.token) cta = { label: content.cta.label, url: `${appBaseUrl()}/sign/${decryptSecret(payload.token)}` };
    else if (payload.documentUrl) cta = { label: content.cta.label, url: `${appBaseUrl()}${payload.documentUrl}` };
  }
  const attachments: Array<{ filename: string; content: Buffer; contentType: string }> = [];
  for (const attachment of payload.attachments ?? []) {
    try {
      attachments.push({ filename: attachment.filename, content: await storage.read(attachment.key), contentType: attachment.contentType });
    } catch (error) {
      log.warn({ error, outboxRowId: row.id }, "native signature notice attachment could not be read; sending without it");
    }
  }
  const delivered = await sendRecorded(
    row,
    database,
    {
      to: payload.recipientEmail,
      subject: content.subject,
      react: createElement(SignatureNotice, {
        ...brand,
        recipientName: payload.recipientName ?? "there",
        heading: content.heading,
        paragraphs: content.paragraphs,
        rows: content.rows,
        cta,
        footnote: content.footnote,
      }),
      ...(attachments.length ? { attachments } : {}),
      ...deliveryOptions(row),
    },
    row.actorId,
  );
  if (!delivered) { await markFailed(row.id, "Email provider did not accept the native signature notice.", database); return false; }
  await markSent(row.id, delivered, database);
  return true;
}

async function deliverNativeSignatureOtp(row: OutboxRow, database: typeof db = db): Promise<boolean> {
  const payload = row.payload as { code?: { ciphertext: string; iv: string; tag: string }; recipientEmail?: string; recipientName?: string } | null;
  if (!payload?.code || !payload.recipientEmail) { await markFailed(row.id, "Invalid native signature OTP payload.", database); return false; }
  const code = decryptSecret(payload.code);
  const delivered = await sendRecorded(row, database, {
    to: payload.recipientEmail,
    subject: "Your Harly Signature verification code",
    react: createElement("div", null,
      createElement("p", null, `Hello ${payload.recipientName ?? "there"},`),
      createElement("p", null, "Use this one-time code to continue signing:"),
      createElement("p", { style: { fontSize: "24px", fontWeight: 700, letterSpacing: "0.2em" } }, code),
      createElement("p", null, "This code expires in 10 minutes and can only be used once."),
    ),
    ...deliveryOptions(row),
  });
  if (!delivered) { await markFailed(row.id, "Email provider did not accept the native signature OTP.", database); return false; }
  await markSent(row.id, delivered, database);
  return true;
}

/** Insert a durable outbox row and return its id. The caller is expected to
 *  invoke `processEmailOutbox({ ids })` to attempt immediate delivery; any row
 *  left `pending`/`failed` is retried by the scheduler (F4-03). */
export async function enqueueEmailOutbox(
  workspaceId: string,
  kind: string,
  payload: Record<string, unknown>,
  dedupeKey?: string,
  actorId?: string,
  database: typeof db = db,
  options?: EnqueueOptions,
): Promise<string> {
  const snapshotPayload = await snapshotRecipientLocale(
    workspaceId,
    kind,
    payload,
    database,
  );
  const resolvedDedupeKey =
    dedupeKey ??
    createHash("sha256")
      .update(`${kind}:${JSON.stringify(payload)}`)
      .digest("hex");
  const [row] = await database
    .insert(emailOutbox)
    .values({
      workspaceId,
      kind,
      payload: snapshotPayload,
      dedupeKey: resolvedDedupeKey,
      actorId: actorId ?? null,
      sendAt: options?.sendAt ?? null,
    })
    .onConflictDoNothing({
      target: [emailOutbox.workspaceId, emailOutbox.dedupeKey],
    })
    .returning({ id: emailOutbox.id });
  if (row) return row.id;
  const [existing] = await database
    .select({ id: emailOutbox.id })
    .from(emailOutbox)
    .where(
      and(
        eq(emailOutbox.workspaceId, workspaceId),
        eq(emailOutbox.dedupeKey, resolvedDedupeKey),
      ),
    )
    .limit(1);
  if (!existing) throw new Error("Email outbox deduplication failed.");
  if (options?.resetTerminal) {
    // An explicit send after a terminal outcome starts a fresh attempt. A row
    // the provider accepted is never reset: resetting it could send it twice.
    await database
      .update(emailOutbox)
      .set({
        status: "pending",
        attempts: 0,
        nextRetryAt: null,
        lastError: null,
        lockedAt: null,
        lockedBy: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(emailOutbox.id, existing.id),
          inArray(emailOutbox.status, ["failed", "cancelled"]),
          isNull(emailOutbox.providerMessageId),
          isNull(emailOutbox.sentAt),
          // An unknown outcome may already be delivered: only an operator's explicit retry may send it again.
          sql`coalesce(${emailOutbox.lastError}, '') not like ${`${UNKNOWN_OUTCOME_PREFIX}%`}`,
        ),
      );
  }
  return existing.id;
}

/** Freeze the candidate's explicit preference into the durable row. Retries
 * render from this snapshot even if the candidate changes their preference. */
async function snapshotRecipientLocale(
  workspaceId: string,
  kind: string,
  payload: Record<string, unknown>,
  database: typeof db,
): Promise<Record<string, unknown>> {
  const candidateEmail =
    typeof payload.candidateEmail === "string"
      ? payload.candidateEmail
      : kind === "automation.email" && typeof payload.to === "string"
        ? payload.to
        : null;
  const offerId = typeof payload.offerId === "string" ? payload.offerId : null;
  const candidateFacingKind =
    kind === "application.received.candidate" ||
    kind === "offer.extended" ||
    kind === "offer.reminder" ||
    kind === "offer.withdrawn" ||
    kind.startsWith("pipeline.") ||
    // Interviewer notices go to a teammate; their language is read at delivery.
    (kind.startsWith("interview.") && kind !== "interview.interviewer") ||
    kind === "automation.email" ||
    kind === "candidate.bulk" ||
    kind === "privacy.request.received";
  if (!candidateFacingKind) return payload;

  let preferredEmailLocale: string | null | undefined;
  if ((kind === "offer.extended" || kind === "offer.reminder") && offerId) {
    const [recipient] = await database
      .select({ preferredEmailLocale: candidates.preferredEmailLocale })
      .from(offers)
      .innerJoin(
        candidates,
        and(
          eq(candidates.id, offers.candidateId),
          eq(candidates.workspaceId, workspaceId),
          isNull(candidates.deletedAt),
        ),
      )
      .where(and(eq(offers.workspaceId, workspaceId), eq(offers.id, offerId)))
      .limit(1);
    preferredEmailLocale = recipient?.preferredEmailLocale;
  } else if (candidateEmail) {
    const [recipient] = await database
      .select({ preferredEmailLocale: candidates.preferredEmailLocale })
      .from(candidates)
      .where(
        and(
          eq(candidates.workspaceId, workspaceId),
          sql`lower(${candidates.email}) = ${candidateEmail.trim().toLowerCase()}`,
          isNull(candidates.deletedAt),
        ),
      )
      .limit(1);
    preferredEmailLocale = recipient?.preferredEmailLocale;
  }

  return {
    ...payload,
    recipientLocale: resolveEmailLocale(preferredEmailLocale),
  };
}

export type EnqueueOptions = {
  /**
   * Hold the row until this time. It stays `pending`, so it is visible in the
   * delivery log and can be cancelled until a worker sends it. Omit to send as
   * soon as a worker claims the row.
   */
  sendAt?: Date;
  /**
   * Set by an explicit user send. A conflicting row that ended `failed` or
   * `cancelled` is reset and sent again instead of being returned as-is.
   */
  resetTerminal?: boolean;
};

function deliveryOptions(row: OutboxRow) {
  return {
    messageId: outboxMessageId(row.id),
    idempotencyKey: row.id,
    headers: { "X-Harly-Outbox-Id": row.id } as Record<string, string>,
  };
}

/**
 * Delivery options for an email addressed to a candidate: the Reply-To that
 * routes a reply back to the team (see `resolveCandidateReplyTo`) and, for bulk
 * and automated mail, the one-click unsubscribe headers.
 */
async function candidateDeliveryOptions(
  row: OutboxRow,
  recipient: {
    email: string;
    applicationId?: string | null;
    candidateId?: string | null;
    /** A Reply-To already resolved when the row was queued; wins over a fresh lookup. */
    replyTo?: string | null;
  },
) {
  const base = deliveryOptions(row);
  const replyTo =
    recipient.replyTo ??
    (await resolveCandidateReplyTo({
      workspaceId: row.workspaceId,
      applicationId: recipient.applicationId,
      candidateId: recipient.candidateId,
    }));
  return {
    ...base,
    ...(replyTo ? { replyTo } : {}),
    headers: BULK_OUTBOX_KINDS.has(row.kind)
      ? {
          ...base.headers,
          ...unsubscribeHeaders({ workspaceId: row.workspaceId, email: recipient.email }),
        }
      : base.headers,
  };
}

/**
 * Best-effort: record a candidate-facing outbound email in the canonical
 * conversation model (mail_threads/mail_messages) so it appears in the Inbox
 * and the candidate timeline, and so inbound replies thread onto it. Never
 * throws — the email was already sent; the conversation record is secondary
 * and must not roll back a successful delivery.
 */
async function recordOutboundConversation(input: {
  workspaceId: string;
  toEmail: string;
  subject: string;
  /** What the provider accepted; its plain-text part is the record of what the candidate read. */
  delivered: Exclude<Awaited<ReturnType<typeof sendWorkspaceEmail>>, false>;
  /** Used only when the provider result carries no text. */
  textBody?: string;
  outboxRowId: string;
  candidateId?: string | null;
  applicationId?: string | null;
}): Promise<void> {
  try {
    let candidateId = input.candidateId ?? null;
    if (!candidateId) {
      const [found] = await db
        .select({ id: candidates.id })
        .from(candidates)
        .where(
          and(
            eq(candidates.workspaceId, input.workspaceId),
            sql`lower(${candidates.email}) = ${input.toEmail.trim().toLowerCase()}`,
            isNull(candidates.deletedAt),
          ),
        )
        .limit(1);
      candidateId = found?.id ?? null;
    }
    if (!candidateId) return; // No candidate to thread onto; skip silently.

    const sentFrom = input.delivered.from ?? process.env.EMAIL_FROM ?? "noreply@harly.dev";
    const fromEmail = sentFrom.match(/<([^<>\s]+)>/)?.[1] ?? sentFrom.trim();
    await insertCanonicalMessage({
      workspaceId: input.workspaceId,
      source: "provider",
      mailboxId: null,
      subject: input.subject,
      participantEmail: input.toEmail,
      candidateId,
      applicationId: input.applicationId ?? null,
      direction: "outbound",
      fromEmail,
      toEmails: [input.toEmail],
      textBody: input.delivered.text ?? input.textBody ?? "",
      messageId: outboxMessageId(input.outboxRowId),
      receivedAt: new Date(),
      readAt: new Date(),
    });
  } catch (error) {
    log.warn(
      { error, outboxRowId: input.outboxRowId },
      "failed to record outbound conversation in canonical model",
    );
  }
}

async function hasActiveCandidateRecipient(
  workspaceId: string,
  email: string,
): Promise<boolean> {
  return (await findActiveCandidateIdByEmail(workspaceId, email)) !== null;
}

async function findActiveCandidateIdByEmail(
  workspaceId: string,
  email: string,
): Promise<string | null> {
  const [candidate] = await db
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, workspaceId),
        sql`lower(${candidates.email}) = ${email.trim().toLowerCase()}`,
        isNull(candidates.deletedAt),
      ),
    )
    .limit(1);
  return candidate?.id ?? null;
}

async function hasActiveCandidateRecipientById(
  workspaceId: string,
  candidateId: string,
): Promise<boolean> {
  const [candidate] = await db
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, workspaceId),
        eq(candidates.id, candidateId),
        isNull(candidates.deletedAt),
      ),
    )
    .limit(1);
  return Boolean(candidate);
}

async function deliverOffer(row: OutboxRow, database: typeof db = db): Promise<boolean | "skipped"> {
  const payload = row.payload as {
    offerId?: string;
    terms?: unknown;
    recipientLocale?: string | null;
  } | null;
  const offerId = payload?.offerId;
  if (!offerId) {
    await markFailed(row.id, "Missing offerId in payload.", database);
    return false;
  }

  const [offer] = await db
    .select()
    .from(offers)
    .where(and(eq(offers.workspaceId, row.workspaceId), eq(offers.id, offerId)))
    .limit(1);

  // Idempotency: if the offer was already extended, just acknowledge the row.
  if (offer?.status === "sent") {
    await db
      .update(emailOutbox)
      .set({
        status: "sent",
        sentAt: new Date(),
        nextRetryAt: null,
        lockedAt: null,
        lockedBy: null,
      })
      .where(eq(emailOutbox.id, row.id));
    return true;
  }

  if (!offer || offer.status !== "draft") {
    await markFailed(
      row.id,
      `Offer is not deliverable (status: ${offer?.status ?? "missing"}).`,
      database,
    );
    return false;
  }

  const frozenTerms: OfferTermsSnapshot | null = payload?.terms
    ? parseOfferTermsSnapshot(payload.terms)
    : snapshotOfferTerms(offer);
  if (!frozenTerms || !offerMatchesTerms(offer, frozenTerms)) {
    await markStale(
      row.id,
      "Offer terms changed after the send request; no email was delivered.",
      database,
    );
    return false;
  }

  const [application] = await db
    .select({
      status: applications.status,
      candidateId: applications.candidateId,
      jobId: applications.jobId,
    })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, row.workspaceId),
        eq(applications.id, offer.applicationId),
      ),
    )
    .limit(1);
  if (
    !application ||
    application.status !== "active" ||
    application.candidateId !== offer.candidateId ||
    application.jobId !== offer.jobId
  ) {
    await markFailed(row.id, "The application is no longer active.", database);
    return false;
  }

  const [recipient] = await db
    .select({
      email: candidates.email,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      companyName: organization.name,
    })
    .from(candidates)
    .innerJoin(organization, eq(organization.id, candidates.workspaceId))
    .where(
      and(
        eq(candidates.id, offer.candidateId),
        eq(candidates.workspaceId, row.workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .limit(1);

  if (!recipient?.email) {
    await markFailed(row.id, "The candidate does not have an email address.", database);
    return false;
  }
  if (isSampleEmailAddress(recipient.email)) {
    return skipAsSampleRecipient(row, database);
  }
  const blocked = await findBlockingSuppression(row.workspaceId, [recipient.email], "transactional");
  if (blocked) return failSuppressed(row, blocked.reason, database);
  const replyDelivery = await candidateDeliveryOptions(row, {
    email: recipient.email,
    applicationId: offer.applicationId,
    candidateId: offer.candidateId,
  });

  let delivered: Awaited<ReturnType<typeof sendWorkspaceEmail>> = false;
  const recipientLocale = resolveEmailLocale(payload?.recipientLocale);
  let offerSubject = "";
  const startDate = formatOfferDate(frozenTerms.startDate, recipientLocale);
  const expiresAt = formatOfferDate(frozenTerms.expiresAt, recipientLocale);
  const salary = formatOfferSalary(
    frozenTerms.salaryAmount,
    frozenTerms.currency,
    frozenTerms.salaryPeriod,
    recipientLocale,
  );
  const offerUrl = `${appBaseUrl().replace(/\/$/, "")}/portal/applications/${encodeURIComponent(offer.applicationId)}`;
  try {
    const branding = await getWorkspaceEmailBranding(row.workspaceId);
    // DocuSeal submissions already contain the selected ATS documents. Do not
    // leak a second copy through the notification email or exceed Resend's
    // attachment limits.
    const offerDocuments = offer.esignSubmissionId
      ? []
      : await db
          .select({
            name: documents.name,
            mimeType: documents.mimeType,
            storageKey: documents.storageKey,
          })
          .from(documentAssociations)
          .innerJoin(documents, eq(documents.id, documentAssociations.documentId))
          .where(
            and(
              eq(documentAssociations.workspaceId, row.workspaceId),
              eq(documentAssociations.targetType, "offer"),
              eq(documentAssociations.targetId, offer.id),
              eq(documents.status, "active"),
            ),
          )
          .limit(40);
    const attachments = [] as Array<{ filename: string; content: Buffer; contentType: string }>;
    let attachmentBytes = 0;
    for (const document of offerDocuments) {
      const content = await storage.read(document.storageKey);
      attachmentBytes += content.byteLength;
      if (attachmentBytes > 35 * 1024 * 1024) {
        throw new Error("Offer attachments exceed the email provider's 35 MB limit.");
      }
      attachments.push({ filename: document.name, content, contentType: document.mimeType });
    }

    const custom = await renderActiveEmailTemplate(row.workspaceId, "offer", {
      candidate_first_name: recipient.firstName,
      candidate_last_name: recipient.lastName,
      candidate_full_name: `${recipient.firstName} ${recipient.lastName}`,
      job_title: frozenTerms.title,
      company_name: recipient.companyName,
      offer_salary: salary ?? undefined,
      offer_expiry: expiresAt ?? undefined,
      offer_start_date: startDate ?? undefined,
      offer_url: offerUrl,
    }, recipientLocale);

    const offerSubjectValue = custom
      ? custom.subject
      : offerExtendedSubject({
          companyName: recipient.companyName,
          jobTitle: frozenTerms.title,
          locale: recipientLocale,
        });
    offerSubject = offerSubjectValue;

    delivered = await sendRecorded(
      row,
      database,
      custom
        ? {
            to: recipient.email,
            subject: offerSubject,
            react: createElement(CustomTemplateEmail, {
              bodyHtml: custom.bodyHtml,
              locale: recipientLocale,
              companyName: recipient.companyName,
              companyLogoUrl: branding.logoUrl ?? undefined,
              hideBranding: branding.hideBranding,
              accentColor: branding.primaryColor ?? undefined,
              socialLinks: branding.socialLinks,
            }),
            ...replyDelivery,
            attachments,
          }
        : {
            to: recipient.email,
            subject: offerSubject,
            react: createElement(OfferExtended, {
              candidateName: recipient.firstName,
              companyName: recipient.companyName,
              companyLogoUrl: branding.logoUrl ?? undefined,
              hideBranding: branding.hideBranding,
              accentColor: branding.primaryColor ?? undefined,
              socialLinks: branding.socialLinks,
              jobTitle: frozenTerms.title,
              salary,
              startDate,
              expiresAt,
              equity: frozenTerms.equity ?? undefined,
              offerUrl,
              locale: recipientLocale,
            }),
            ...replyDelivery,
            attachments,
          },
      row.actorId,
    );
  } catch (error) {
    log.error(error, "offer email render/send failed");
  }

  if (!delivered) {
    await markFailed(row.id, "Email provider did not accept the offer.", database);
    return false;
  }

  let offerTransitioned = false;
  let sentEvent: PersistedOfferEvent | null = null;
  await db.transaction(async (tx) => {
    const [transitioned] = await tx
      .update(offers)
      .set({ status: "sent", sentAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(offers.workspaceId, row.workspaceId),
          eq(offers.id, offer.id),
          eq(offers.status, "draft"),
          eq(offers.title, frozenTerms.title),
          frozenTerms.salaryAmount === null
            ? isNull(offers.salaryAmount)
            : eq(offers.salaryAmount, frozenTerms.salaryAmount),
          frozenTerms.currency === null
            ? isNull(offers.currency)
            : eq(offers.currency, frozenTerms.currency),
          frozenTerms.salaryPeriod === null
            ? isNull(offers.salaryPeriod)
            : eq(offers.salaryPeriod, frozenTerms.salaryPeriod),
          frozenTerms.equity === null
            ? isNull(offers.equity)
            : eq(offers.equity, frozenTerms.equity),
          frozenTerms.startDate === null
            ? isNull(offers.startDate)
            : eq(offers.startDate, frozenTerms.startDate),
          frozenTerms.expiresAt === null
            ? isNull(offers.expiresAt)
            : eq(offers.expiresAt, frozenTerms.expiresAt),
          frozenTerms.notes === null
            ? isNull(offers.notes)
            : eq(offers.notes, frozenTerms.notes),
          // Revalidate after the provider accepted the email. A withdrawal or
          // terminal application decision must never be overwritten by this
          // worker's late success callback.
          exists(
            db
              .select({ id: applications.id })
              .from(applications)
              .where(
                and(
                  eq(applications.workspaceId, row.workspaceId),
                  eq(applications.id, offer.applicationId),
                  eq(applications.status, "active"),
                ),
              ),
          ),
        ),
      )
      .returning();
    offerTransitioned = Boolean(transitioned);
    if (transitioned) {
      sentEvent = await persistOfferEvent(tx, "offer.sent", transitioned, {
        actorUserId: row.actorId,
      });
    }
    await tx
      .update(emailOutbox)
      .set({
        status: "sent",
        sentAt: new Date(),
        nextRetryAt: null,
        lockedAt: null,
        lockedBy: null,
        providerMessageId: delivered.messageId ?? outboxMessageId(row.id),
      })
      .where(eq(emailOutbox.id, row.id));
  });

  if (!offerTransitioned) {
    log.warn(
      { offerId: offer.id, applicationId: offer.applicationId },
      "offer email delivered after offer/application became non-actionable",
    );
    return true;
  }

  if (sentEvent) {
    await publishOfferEvents([sentEvent]).catch((error) =>
      log.error(error, "offer.sent follow-up failed after commit"),
    );
  }

  if (row.actorId) {
    await db.insert(activityEvents).values({
      workspaceId: row.workspaceId,
      actorId: row.actorId,
      entityType: "application",
      entityId: offer.applicationId,
      type: "offer.sent",
      metadata: { title: offer.title, outboxId: row.id },
    });
  }

  await recordOutboundConversation({
    workspaceId: row.workspaceId,
    toEmail: recipient.email,
    subject: offerSubject,
    outboxRowId: row.id,
    candidateId: offer.candidateId,
    applicationId: offer.applicationId,
    delivered,
  });

  return true;
}

/**
 * "Your offer is still waiting" and "we extended your deadline" emails. They
 * only make sense while the offer is out, so a row whose offer was decided,
 * withdrawn or expired in the meantime is dropped instead of sent.
 */
async function deliverOfferReminder(row: OutboxRow, database: typeof db = db): Promise<boolean | "skipped"> {
  const payload = row.payload as {
    offerId?: string;
    variant?: "reminder" | "deadlineExtended";
    recipientLocale?: string | null;
  } | null;
  if (!payload?.offerId) {
    await markFailed(row.id, "Missing offerId in payload.", database);
    return false;
  }
  const [offer] = await database
    .select()
    .from(offers)
    .where(and(eq(offers.workspaceId, row.workspaceId), eq(offers.id, payload.offerId)))
    .limit(1);
  if (!offer || offer.status !== "sent") {
    await markStale(row.id, "The offer is no longer waiting for an answer.", database);
    return false;
  }
  const [recipient] = await database
    .select({
      email: candidates.email,
      firstName: candidates.firstName,
      companyName: organization.name,
    })
    .from(candidates)
    .innerJoin(organization, eq(organization.id, candidates.workspaceId))
    .where(
      and(
        eq(candidates.id, offer.candidateId),
        eq(candidates.workspaceId, row.workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .limit(1);
  if (!recipient?.email) {
    await markFailed(row.id, "The candidate does not have an email address.", database);
    return false;
  }
  if (isSampleEmailAddress(recipient.email)) return skipAsSampleRecipient(row, database);
  // The recipient is the candidate's address at delivery time, so a bounce or
  // complaint recorded since the offer went out must stop the reminders too.
  const blocked = await findBlockingSuppression(row.workspaceId, [recipient.email], "transactional");
  if (blocked) return failSuppressed(row, blocked.reason, database);

  const locale = resolveEmailLocale(payload.recipientLocale);
  const branding = await getWorkspaceEmailBranding(row.workspaceId);
  const terms = snapshotOfferTerms(offer);
  const variant = payload.variant ?? "reminder";
  let delivered: Awaited<ReturnType<typeof sendWorkspaceEmail>> = false;
  try {
    delivered = await sendRecorded(
      row,
      database,
      {
        to: recipient.email,
        subject: offerExtendedSubject({
          companyName: recipient.companyName,
          jobTitle: terms.title,
          locale,
          variant,
        }),
        react: createElement(OfferExtended, {
          candidateName: recipient.firstName,
          companyName: recipient.companyName,
          companyLogoUrl: branding.logoUrl ?? undefined,
          hideBranding: branding.hideBranding,
          accentColor: branding.primaryColor ?? undefined,
          socialLinks: branding.socialLinks,
          jobTitle: terms.title,
          salary: formatOfferSalary(terms.salaryAmount, terms.currency, terms.salaryPeriod, locale),
          startDate: formatOfferDate(terms.startDate, locale),
          expiresAt: formatOfferDate(terms.expiresAt, locale),
          equity: terms.equity ?? undefined,
          offerUrl: `${appBaseUrl().replace(/\/$/, "")}/portal/applications/${encodeURIComponent(offer.applicationId)}`,
          locale,
          variant,
        }),
        ...deliveryOptions(row),
      },
      row.actorId,
    );
  } catch (error) {
    log.error(error, "offer reminder render/send failed");
  }
  if (!delivered) {
    await markFailed(row.id, "Email provider did not accept the offer reminder.", database);
    return false;
  }
  await database
    .update(emailOutbox)
    .set({
      status: "sent",
      sentAt: new Date(),
      nextRetryAt: null,
      lockedAt: null,
      lockedBy: null,
      providerMessageId: delivered.messageId ?? outboxMessageId(row.id),
    })
    .where(eq(emailOutbox.id, row.id));
  return true;
}

function appBaseUrl(): string {
  return getHarlyPublicOrigin();
}

function splitName(full: string): { first: string; last: string } {
  const parts = full.trim().split(/\s+/);
  if (parts.length === 0) return { first: "", last: "" };
  if (parts.length === 1) return { first: parts[0], last: "" };
  return { first: parts[0], last: parts.slice(1).join(" ") };
}

async function deliverApplicationReceived(
  row: OutboxRow,
  variant: "candidate" | "recruiter",
  database: typeof db = db,
): Promise<boolean> {
  const p = row.payload as {
    candidateEmail?: string;
    ownerEmail?: string;
    candidateFirstName?: string;
    candidateName?: string;
    jobTitle?: string;
    workspaceName?: string;
    workspaceSlug?: string;
    applicationId?: string;
    /** Recruiter email only. Rows queued before it existed link to the list. */
    candidateId?: string;
    portalEnabled?: boolean;
    recipientLocale?: string | null;
  } | null;

  const branding = await getWorkspaceEmailBranding(row.workspaceId);
  let delivered: Awaited<ReturnType<typeof sendWorkspaceEmail>> = false;
  let candidateSubject: string | null = null;

  if (variant === "candidate") {
    if (!p?.candidateEmail) {
      await markFailed(row.id, "Missing candidateEmail in payload.", database);
      return false;
    }
    if (!(await hasActiveCandidateRecipient(row.workspaceId, p.candidateEmail))) {
      await markFailed(row.id, "The candidate is no longer active.", database);
      return false;
    }
    const recipientLocale = resolveEmailLocale(p.recipientLocale);
    // The workspace's canonical board: the site root for the workspace served
    // there, `/board/<slug>` for the others.
    const jobBoardUrl = p.workspaceSlug
      ? (await getPublicBoardLinks(p.workspaceSlug, appBaseUrl())).boardUrl
      : `${appBaseUrl()}/`;
    const portalUrl = p.portalEnabled && p.applicationId
      ? `${appBaseUrl()}/portal/applications/${p.applicationId}`
      : undefined;
    const profileUrl = p.portalEnabled ? `${appBaseUrl()}/portal/profile` : undefined;
    candidateSubject = applicationReceivedCandidateSubject({
      jobTitle: p.jobTitle ?? "",
      companyName: p.workspaceName ?? "",
      locale: recipientLocale,
    });
    delivered = await sendRecorded(row, database, {
      to: p.candidateEmail,
      subject: candidateSubject,
      react: createElement(ApplicationReceivedCandidate, {
        candidateName: p.candidateFirstName ?? "",
        locale: recipientLocale,
        jobTitle: p.jobTitle ?? "",
        companyName: p.workspaceName ?? "",
        companyLogoUrl: branding.logoUrl ?? undefined,
        hideBranding: branding.hideBranding,
        accentColor: branding.primaryColor ?? undefined,
        socialLinks: branding.socialLinks,
        jobBoardUrl,
        portalUrl,
        profileUrl,
      }),
      ...(await candidateDeliveryOptions(row, {
        email: p.candidateEmail,
        applicationId: p.applicationId,
      })),
    });
    if (!delivered) {
      await markFailed(
        row.id,
        "Email provider did not accept the application confirmation.",
        database,
      );
      return false;
    }
  } else {
    if (!p?.ownerEmail) {
      await markFailed(row.id, "Missing ownerEmail in payload.", database);
      return false;
    }
    if (p.candidateEmail && !(await hasActiveCandidateRecipient(row.workspaceId, p.candidateEmail))) {
      await markFailed(row.id, "The candidate is no longer active.", database);
      return false;
    }
    const recipientLocale = resolveEmailLocale(p.recipientLocale);
    const dashboardUrl =
      p.candidateId && p.applicationId
        ? `${appBaseUrl()}/dashboard/candidates/${encodeURIComponent(p.candidateId)}?application=${encodeURIComponent(p.applicationId)}`
        : `${appBaseUrl()}/dashboard/candidates`;
    delivered = await sendRecorded(row, database, {
      to: p.ownerEmail,
      subject: applicationReceivedRecruiterSubject({
        candidateName: p.candidateName ?? "",
        jobTitle: p.jobTitle ?? "",
        locale: recipientLocale,
      }),
      react: createElement(ApplicationReceivedRecruiter, {
        candidateName: p.candidateName ?? "",
        locale: recipientLocale,
        candidateEmail: p.candidateEmail ?? "",
        jobTitle: p.jobTitle ?? "",
        dashboardUrl,
        branding,
      }),
      ...deliveryOptions(row),
    });
    if (!delivered) {
      await markFailed(
        row.id,
        "Email provider did not accept the recruiter notification.",
        database,
      );
      return false;
    }
  }

  await markSent(row.id, delivered, database);
  if (variant === "candidate" && candidateSubject && p?.candidateEmail) {
    await recordOutboundConversation({
      workspaceId: row.workspaceId,
      toEmail: p.candidateEmail,
      subject: candidateSubject,
      outboxRowId: row.id,
      delivered,
      applicationId: p.applicationId,
    });
  }
  return true;
}

async function deliverPipelineEmail(
  row: OutboxRow,
  database: typeof db = db,
): Promise<boolean | "skipped"> {
  const p = row.payload as {
    candidateEmail?: string;
    candidateName?: string;
    applicationId?: string;
    jobTitle?: string;
    stageName?: string;
    /** The stage the email announces, when the producer recorded its id. */
    stageId?: string | null;
    workspaceName?: string;
    type?: "stage" | "rejected";
    /** Rejection only: chosen template id, `null` = built-in, absent = active. */
    templateId?: string | null;
    recipientLocale?: string | null;
  } | null;

  if (!p?.candidateEmail) {
    await markFailed(row.id, "Missing candidateEmail in payload.", database);
    return false;
  }
  if (!p.applicationId) {
    await markFailed(row.id, "Missing applicationId in payload.", database);
    return false;
  }
  if (!(await hasActiveCandidateRecipient(row.workspaceId, p.candidateEmail))) {
    await markFailed(row.id, "The candidate is no longer active.", database);
    return false;
  }

  const isStage = p.type === "stage";

  // The email is queued when the change happens and may be sent minutes or
  // hours later (retries, a deferred rejection). Only send it while it is still
  // true, and describe the stage as it is named for candidates now.
  let application = await loadApplicationEmailState(row.workspaceId, p.applicationId);
  // A stage update queued before a rejection the candidate has not heard about
  // still goes out: keeping it back would tell them something happened.
  if (isStage && application?.status === "rejected") {
    const [seen] = await asCandidateSees(row.workspaceId, [
      { id: p.applicationId, status: application.status as string, currentStageId: application.stageId, updatedAt: new Date() },
    ]);
    if (seen?.status === "active") {
      application = {
        ...application,
        status: "active",
        stageId: seen.currentStageId ?? application.stageId,
        // The stored stage is the rejected one: name it as it was queued.
        stageName: p.stageName ?? "",
        candidateStageName: p.stageName ?? "",
      };
    }
  }
  const verdict = judgePipelineEmail({
    type: isStage ? "stage" : "rejected",
    application,
    announced: { stageId: p.stageId, stageName: p.stageName },
  });
  if (!verdict.send) return cancelOutOfDate(row, verdict.note, database);
  if (isStage && application && !application.showApplicationStatus) {
    return cancelOutOfDate(
      row,
      "Not sent: this workspace does not show application status to candidates.",
      database,
    );
  }
  const recipientLocale = resolveEmailLocale(p.recipientLocale);
  // Default stage names read in the candidate's language, as on the dashboard; custom names stay as written.
  const stageName = stageLabel(
    application?.candidateStageName ?? p.stageName ?? "",
    translatorFor(recipientLocale, "labels.pipeline.stages"),
  );

  const branding = await getWorkspaceEmailBranding(row.workspaceId);
  const { first, last } = splitName(p.candidateName ?? "");
  const portalUrl = `${appBaseUrl()}/portal/applications/${p.applicationId}`;
  const workspaceName = p.workspaceName ?? application?.companyName ?? "";
  const templateType = isStage ? "stage_change" : "rejection";
  const templateValues = {
    candidate_first_name: first,
    candidate_last_name: last,
    candidate_full_name: p.candidateName ?? "",
    job_title: p.jobTitle ?? "",
    stage_name: isStage ? stageName : undefined,
    company_name: workspaceName,
    portal_link: portalUrl,
    sender_name: (await loadActorName(row.actorId)) ?? workspaceName,
  };

  // A rejection can name its template (RejectDialog). `null` asks for the
  // built-in email; an id that no longer exists falls back to the active one.
  const chosenTemplateId = !isStage ? p.templateId : undefined;
  const chosen =
    typeof chosenTemplateId === "string"
      ? await renderRejectionTemplateById(
          row.workspaceId,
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
          row.workspaceId,
          templateType,
          templateValues,
          recipientLocale,
        ));

  const pipelineSubject = custom
    ? custom.subject
    : isStage
      ? candidateStageUpdateSubject({
          jobTitle: p.jobTitle ?? "",
          stageName,
          locale: recipientLocale,
        })
      : candidateRejectedSubject({
          jobTitle: p.jobTitle ?? "",
          companyName: workspaceName,
          locale: recipientLocale,
        });

  const sendOptions = {
    to: p.candidateEmail,
    subject: pipelineSubject,
    ...(await candidateDeliveryOptions(row, {
      email: p.candidateEmail,
      applicationId: p.applicationId,
    })),
  };
  const brand = {
    companyName: workspaceName,
    companyLogoUrl: branding.logoUrl ?? undefined,
    hideBranding: branding.hideBranding,
    accentColor: branding.primaryColor ?? undefined,
    socialLinks: branding.socialLinks,
  };

  let delivered: Awaited<ReturnType<typeof sendWorkspaceEmail>> = false;
  try {
    delivered = await sendRecorded(
      row,
      database,
      {
        ...sendOptions,
        react: custom
          ? createElement(CustomTemplateEmail, {
              ...brand,
              bodyHtml: custom.bodyHtml,
              locale: recipientLocale,
            })
          : isStage
            ? createElement(CandidateStageUpdate, {
                ...brand,
                candidateName: greetingName(p.candidateName),
                jobTitle: p.jobTitle ?? "",
                stageName,
                portalUrl,
                locale: recipientLocale,
              })
            : createElement(CandidateRejected, {
                ...brand,
                candidateName: greetingName(p.candidateName),
                jobTitle: p.jobTitle ?? "",
                portalUrl,
                locale: recipientLocale,
              }),
      },
      row.actorId,
    );
  } catch (error) {
    log.error(error, "pipeline email render/send failed");
  }

  if (!delivered) {
    await markFailed(
      row.id,
      "Email provider did not accept the pipeline email.",
      database,
    );
    return false;
  }

  await markSent(row.id, delivered, database);
  await recordOutboundConversation({
    workspaceId: row.workspaceId,
    toEmail: p.candidateEmail,
    subject: pipelineSubject,
    outboxRowId: row.id,
    delivered,
    candidateId: application?.candidateId,
    applicationId: p.applicationId,
  });
  return true;
}

type InterviewEmailPayload = {
  candidateEmail?: string;
  candidateName?: string;
  companyName?: string;
  jobTitle?: string;
  interviewType?: string;
  /** Stable ids; rendered in the recipient's language. `interviewType` and `mode` are the sender's-language fallback for older rows. */
  interviewTypeId?: string;
  modeId?: string;
  scheduledAt?: string;
  /** IANA zone the interview was scheduled in. Missing on older payloads. */
  timeZone?: string | null;
  mode?: string;
  location?: string;
  durationMins?: number;
  /**
   * What the team chose to tell the candidate. The internal interview notes
   * never reach this payload; older queued rows carried them under `notes`,
   * which is deliberately ignored.
   */
  candidateMessage?: string;
  replyTo?: string | null;
  interviewerName?: string;
  recipientLocale?: string | null;
  /** Stable calendar identity and revision; older rows lack them. */
  interviewId?: string;
  revision?: number;
};

const APPLICATION_CLOSED_NOTE = "The application is no longer active.";

/** Nobody is reminded of an interview for an application that was closed. */
function applicationClosed(current: { applicationStatus?: string } | null): boolean {
  return Boolean(current?.applicationStatus && current.applicationStatus !== "active");
}

/**
 * Re-read the interview at delivery. A queued email can wait behind a retry or
 * an outage while the interview is canceled or moved; sending the stale invite
 * then would contradict what the candidate was already told.
 * Returns the reason to drop the email, or null to send it.
 */
export function staleInterviewEmailReason(
  kind: string,
  payload: Pick<InterviewEmailPayload, "scheduledAt" | "revision">,
  current: {
    status: string;
    scheduledAt: Date;
    updatedAt: Date;
    applicationStatus?: string;
  } | null,
): string | null {
  if (!current) return null;
  if (kind === "interview.canceled") return null;
  if (current.status !== "scheduled") return "The interview is no longer scheduled.";
  if (kind === "interview.reminder") {
    return applicationClosed(current) ? APPLICATION_CLOSED_NOTE : null;
  }
  // A newer change superseded this email: it will send (or has sent) its own.
  if (
    typeof payload.revision === "number" &&
    current.updatedAt.getTime() > payload.revision &&
    payload.scheduledAt &&
    new Date(payload.scheduledAt).getTime() !== current.scheduledAt.getTime()
  ) {
    return "The interview was moved after this email was queued.";
  }
  return null;
}

async function currentInterviewState(
  workspaceId: string,
  interviewId: string | undefined,
  database: typeof db,
) {
  if (!interviewId) return null;
  const [state] = await database
    .select({
      applicationId: interviews.applicationId,
      status: interviews.status,
      scheduledAt: interviews.scheduledAt,
      updatedAt: interviews.updatedAt,
      applicationStatus: applications.status,
    })
    .from(interviews)
    .innerJoin(applications, eq(applications.id, interviews.applicationId))
    .where(and(eq(interviews.id, interviewId), eq(interviews.workspaceId, workspaceId)))
    .limit(1);
  if (!state) return null;
  // Reminders and cancellations read as usual while a rejection is held.
  const held =
    state.applicationStatus === "rejected" &&
    (await rejectionsHeldFromCandidate(workspaceId, [state.applicationId])).has(state.applicationId);
  return held ? { ...state, applicationStatus: "active" as const } : state;
}

async function cancelStaleInterviewEmail(
  row: OutboxRow,
  reason: string,
  database: typeof db,
): Promise<"skipped"> {
  await database
    .update(emailOutbox)
    .set({
      status: "cancelled",
      lastError: reason,
      nextRetryAt: null,
      lockedAt: null,
      lockedBy: null,
    })
    .where(eq(emailOutbox.id, row.id));
  log.info({ outboxRowId: row.id, kind: row.kind, reason }, "interview email dropped: stale");
  return "skipped";
}

async function deliverInterviewEmail(row: OutboxRow, database: typeof db = db): Promise<boolean | "skipped"> {
  const payload = row.payload as InterviewEmailPayload | null;
  if (!payload?.candidateEmail || !payload.companyName || !payload.jobTitle) {
    await markFailed(row.id, "Missing interview email recipient or context.", database);
    return false;
  }
  if (!(await hasActiveCandidateRecipient(row.workspaceId, payload.candidateEmail))) {
    await markFailed(row.id, "The candidate is no longer active.", database);
    return false;
  }

  const when = payload.scheduledAt ? new Date(payload.scheduledAt) : null;
  if (!when || Number.isNaN(when.getTime())) {
    await markFailed(row.id, "Missing or invalid interview schedule.", database);
    return false;
  }

  const current = await currentInterviewState(row.workspaceId, payload.interviewId, database);
  const stale = staleInterviewEmailReason(row.kind, payload, current);
  if (stale) return cancelStaleInterviewEmail(row, stale, database);

  const timeZone = resolveInterviewTimeZone(payload.timeZone);
  const recipientLocale = resolveEmailLocale(payload.recipientLocale);
  const whenLabel = formatInterviewWhen(when, timeZone, recipientLocale);
  // Date and time as separate template variables: a custom template can say
  // "on {{interview_date}} at {{interview_time}}" without repeating the other.
  const dateLabel = new Intl.DateTimeFormat(recipientLocale, {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(when);
  const timeLabel = new Intl.DateTimeFormat(recipientLocale, {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(when);
  const branding = await getWorkspaceEmailBranding(row.workspaceId);
  const recipientLabels = translatorFor(recipientLocale, "labels.interviews");
  const interviewTypeLabel = payload.interviewTypeId
    ? interviewTypeTitle(recipientLabels, payload.interviewTypeId)
    : (payload.interviewType ?? interviewTypeTitle(recipientLabels, ""));
  const interviewModeLabel = payload.modeId
    ? interviewModeTitle(recipientLabels, payload.modeId)
    : payload.mode;
  const [firstName, ...lastName] = (payload.candidateName ?? "")
    .trim()
    .split(/\s+/);
  const common = {
    candidateName: firstName ?? "",
    locale: recipientLocale,
    companyName: payload.companyName,
    companyLogoUrl: branding.logoUrl ?? undefined,
    hideBranding: branding.hideBranding,
    accentColor: branding.primaryColor ?? undefined,
    socialLinks: branding.socialLinks,
    jobTitle: payload.jobTitle,
  };
  const duration = payload.durationMins
    ? `${payload.durationMins} min`
    : undefined;
  let delivered: Awaited<ReturnType<typeof sendWorkspaceEmail>> = false;
  let interviewSubject = "";
  // One calendar entry per interview: the invite, every reschedule and the
  // cancellation share the UID and carry a non-decreasing SEQUENCE.
  const calendarUid = payload.interviewId ?? row.id;
  const calendarSequence =
    typeof payload.revision === "number" ? Math.floor(payload.revision / 1000) : 0;
  const calendarAttachments = (method: "REQUEST" | "CANCEL") => [
    buildIcsAttachment({
      uid: interviewIcsUid(calendarUid),
      method,
      sequence: calendarSequence,
      summary: `${interviewTypeLabel} — ${payload.jobTitle}`,
      start: when,
      durationMins: payload.durationMins ?? 60,
      description: method === "REQUEST" ? payload.candidateMessage : undefined,
      location: payload.location,
      organizer: payload.replyTo
        ? { email: payload.replyTo, name: payload.companyName }
        : undefined,
      attendee: payload.candidateEmail
        ? { email: payload.candidateEmail, name: payload.candidateName }
        : undefined,
    }),
  ];

  try {
    if (row.kind === "interview.scheduled") {
      const custom = await renderActiveEmailTemplate(
        row.workspaceId,
        "interview_invite",
        {
          candidate_first_name: firstName ?? "",
          candidate_last_name: lastName.join(" "),
          candidate_full_name: payload.candidateName ?? "",
          company_name: payload.companyName,
          job_title: payload.jobTitle,
          interview_date: dateLabel,
          interview_time: timeLabel,
          interview_location: payload.location,
          meeting_link: meetingUrl(payload.location) ?? undefined,
          interview_duration: duration,
          interviewer_name: payload.interviewerName,
        },
        recipientLocale,
      );
      interviewSubject = custom
        ? custom.subject
        : interviewScheduledSubject({
            companyName: payload.companyName,
            jobTitle: payload.jobTitle,
            locale: recipientLocale,
          });
      delivered = await sendRecorded(
        row,
        database,
        custom
          ? {
              to: payload.candidateEmail,
              subject: interviewSubject,
              react: createElement(CustomTemplateEmail, {
                bodyHtml: custom.bodyHtml,
                locale: recipientLocale,
                interview: {
                  when: whenLabel,
                  location: payload.location,
                  candidateMessage: payload.candidateMessage,
                },
                companyName: payload.companyName,
                companyLogoUrl: branding.logoUrl ?? undefined,
                hideBranding: branding.hideBranding,
                accentColor: branding.primaryColor ?? undefined,
                socialLinks: branding.socialLinks,
              }),
              attachments: calendarAttachments("REQUEST"),
              ...(await candidateDeliveryOptions(row, { email: payload.candidateEmail, replyTo: payload.replyTo })),
            }
          : {
              to: payload.candidateEmail,
              subject: interviewSubject,
              attachments: calendarAttachments("REQUEST"),
              react: createElement(InterviewScheduled, {
                ...common,
                interviewType: interviewTypeLabel,
                when: whenLabel,
                mode: interviewModeLabel ?? interviewModeTitle(recipientLabels, "video"),
                location: payload.location,
                duration,
                startIso: when.toISOString(),
                durationMins: payload.durationMins,
                candidateMessage: payload.candidateMessage,
                locale: recipientLocale,
              }),
              ...(await candidateDeliveryOptions(row, { email: payload.candidateEmail, replyTo: payload.replyTo })),
            },
        row.actorId,
      );
    } else if (row.kind === "interview.rescheduled") {
      interviewSubject = interviewRescheduledSubject({
        companyName: payload.companyName,
        jobTitle: payload.jobTitle,
        locale: recipientLocale,
      });
      delivered = await sendRecorded(
        row,
        database,
        {
          to: payload.candidateEmail,
          subject: interviewSubject,
          attachments: calendarAttachments("REQUEST"),
          react: createElement(InterviewRescheduled, {
            ...common,
            interviewType: interviewTypeLabel,
            when: whenLabel,
            mode: interviewModeLabel ?? interviewModeTitle(recipientLabels, "video"),
            location: payload.location,
            duration,
            startIso: when.toISOString(),
            durationMins: payload.durationMins,
            candidateMessage: payload.candidateMessage,
          }),
          ...(await candidateDeliveryOptions(row, { email: payload.candidateEmail, replyTo: payload.replyTo })),
        },
        row.actorId,
      );
    } else if (row.kind === "interview.reminder") {
      interviewSubject = interviewReminderSubject({
        companyName: payload.companyName,
        jobTitle: payload.jobTitle,
        locale: recipientLocale,
      });
      delivered = await sendRecorded(
        row,
        database,
        {
          to: payload.candidateEmail,
          subject: interviewSubject,
          react: createElement(InterviewReminder, {
            ...common,
            interviewType: interviewTypeLabel,
            when: whenLabel,
            mode: interviewModeLabel ?? interviewModeTitle(recipientLabels, "video"),
            location: payload.location,
            duration,
            candidateMessage: payload.candidateMessage,
          }),
          ...(await candidateDeliveryOptions(row, { email: payload.candidateEmail, replyTo: payload.replyTo })),
        },
        row.actorId,
      );
    } else {
      interviewSubject = interviewCanceledSubject({
        companyName: payload.companyName,
        jobTitle: payload.jobTitle,
        locale: recipientLocale,
      });
      delivered = await sendRecorded(
        row,
        database,
        {
          to: payload.candidateEmail,
          subject: interviewSubject,
          attachments: calendarAttachments("CANCEL"),
          react: createElement(InterviewCanceled, {
            ...common,
            interviewType: interviewTypeLabel,
            when: whenLabel,
            offerNewTime: !current || current.applicationStatus === "active",
          }),
          ...(await candidateDeliveryOptions(row, { email: payload.candidateEmail, replyTo: payload.replyTo })),
        },
        row.actorId,
      );
    }
  } catch (error) {
    log.error(error, "interview email render/send failed");
  }

  if (!delivered) {
    await markFailed(
      row.id,
      "Email provider did not accept the interview email.",
      database,
    );
    return false;
  }
  await markSent(row.id, delivered, database);
  const summary = [
    `${interviewSubject} — ${whenLabel}`,
    row.kind === "interview.scheduled"
      ? [
          interviewTypeLabel,
          interviewModeLabel ?? interviewModeTitle(recipientLabels, "video"),
          payload.location,
        ]
          .filter(Boolean)
          .join(" · ")
      : null,
  ]
    .filter(Boolean)
    .join("\n");
  await recordOutboundConversation({
    workspaceId: row.workspaceId,
    toEmail: payload.candidateEmail,
    subject: interviewSubject,
    outboxRowId: row.id,
    delivered,
    textBody: summary,
  });
  return true;
}

type InterviewerEmailPayload = {
  recipientEmail?: string;
  recipientName?: string;
  recipientRole?: string;
  action?: InterviewTeamNoticeAction;
  candidateName?: string;
  companyName?: string;
  jobTitle?: string;
  interviewType?: string;
  interviewTypeId?: string;
  modeId?: string;
  mode?: string;
  scheduledAt?: string;
  timeZone?: string | null;
  location?: string;
  durationMins?: number;
  notes?: string;
  panel?: string[];
  candidateUrl?: string;
  interviewId?: string;
  revision?: number;
};

/**
 * Email to a teammate on an interview, with the calendar file: the invitation,
 * a change, a cancellation, the 24 hour reminder, and the overdue-feedback
 * nudge. This is how an interviewer learns of an interview whatever video
 * tool and calendar the workspace uses.
 */
async function deliverInterviewerEmail(row: OutboxRow, database: typeof db = db): Promise<boolean | "skipped"> {
  const payload = row.payload as InterviewerEmailPayload | null;
  if (
    !payload?.recipientEmail ||
    !payload.companyName ||
    !payload.jobTitle ||
    !payload.candidateName ||
    !payload.action ||
    !payload.interviewId
  ) {
    await markFailed(row.id, "Missing interviewer email recipient or context.", database);
    return false;
  }
  const when = payload.scheduledAt ? new Date(payload.scheduledAt) : null;
  if (!when || Number.isNaN(when.getTime())) {
    await markFailed(row.id, "Missing or invalid interview schedule.", database);
    return false;
  }
  const current = await currentInterviewState(row.workspaceId, payload.interviewId, database);
  if (payload.action === "scheduled" || payload.action === "rescheduled" || payload.action === "reminder") {
    if (current && current.status !== "scheduled") {
      return cancelStaleInterviewEmail(row, "The interview is no longer scheduled.", database);
    }
    if (payload.action === "reminder" && applicationClosed(current)) {
      return cancelStaleInterviewEmail(row, APPLICATION_CLOSED_NOTE, database);
    }
  }

  const timeZone = resolveInterviewTimeZone(payload.timeZone);
  const locale = resolveEmailLocale(await loadTeamMemberEmailLocale(payload.recipientEmail, database));
  const whenLabel = formatInterviewWhen(when, timeZone, locale);
  const branding = await getWorkspaceEmailBranding(row.workspaceId);
  const labels = translatorFor(locale, "labels.interviews");
  const interviewType = payload.interviewTypeId
    ? interviewTypeTitle(labels, payload.interviewTypeId)
    : (payload.interviewType ?? interviewTypeTitle(labels, ""));
  const mode = payload.modeId ? interviewModeTitle(labels, payload.modeId) : payload.mode;
  const duration = payload.durationMins ? `${payload.durationMins} min` : undefined;
  const subject = interviewTeamNoticeSubject({
    action: payload.action,
    candidateName: payload.candidateName,
    jobTitle: payload.jobTitle,
    locale,
  });
  const calendarSequence =
    typeof payload.revision === "number" ? Math.floor(payload.revision / 1000) : 0;
  const attachments =
    payload.action === "feedback_due"
      ? undefined
      : [
          buildIcsAttachment({
            uid: interviewIcsUid(payload.interviewId),
            method: payload.action === "canceled" ? "CANCEL" : "REQUEST",
            sequence: calendarSequence,
            summary: `${interviewType} — ${payload.candidateName} (${payload.jobTitle})`,
            start: when,
            durationMins: payload.durationMins ?? 60,
            location: payload.location,
            organizer: { email: payload.recipientEmail, name: payload.companyName },
            attendee: { email: payload.recipientEmail, name: payload.recipientName },
          }),
        ];

  let delivered: Awaited<ReturnType<typeof sendWorkspaceEmail>> = false;
  try {
    delivered = await sendRecorded(
      row,
      database,
      {
        to: payload.recipientEmail,
        subject,
        attachments,
        react: createElement(InterviewTeamNotice, {
          action: payload.action,
          recipientName: payload.recipientName,
          locale,
          companyName: payload.companyName,
          companyLogoUrl: branding.logoUrl ?? undefined,
          hideBranding: branding.hideBranding,
          accentColor: branding.primaryColor ?? undefined,
          socialLinks: branding.socialLinks,
          candidateName: payload.candidateName,
          jobTitle: payload.jobTitle,
          interviewType,
          when: whenLabel,
          mode,
          location: payload.location,
          duration,
          panel: payload.panel,
          notes: payload.notes,
          candidateUrl: payload.candidateUrl,
        }),
        ...deliveryOptions(row),
      },
      row.actorId,
    );
  } catch (error) {
    log.error(error, "interviewer email render/send failed");
  }
  if (!delivered) {
    await markFailed(row.id, "Email provider did not accept the interviewer email.", database);
    return false;
  }
  await markSent(row.id, delivered, database);
  return true;
}

async function deliverOfferWithdrawn(row: OutboxRow, database: typeof db = db): Promise<boolean> {
  const payload = row.payload as {
    candidateEmail?: string;
    candidateName?: string;
    companyName?: string;
    jobTitle?: string;
    recipientLocale?: string | null;
  } | null;
  if (!payload?.candidateEmail || !payload.companyName || !payload.jobTitle) {
    await markFailed(
      row.id,
      "Missing withdrawn-offer email recipient or context.",
      database,
    );
    return false;
  }
  const candidateId = await findActiveCandidateIdByEmail(row.workspaceId, payload.candidateEmail);
  if (!candidateId) {
    await markFailed(row.id, "The candidate is no longer active.", database);
    return false;
  }
  const branding = await getWorkspaceEmailBranding(row.workspaceId);
  const recipientLocale = resolveEmailLocale(payload.recipientLocale);
  const withdrawnSubject = offerWithdrawnSubject({
    companyName: payload.companyName,
    jobTitle: payload.jobTitle,
    locale: recipientLocale,
  });
  const delivered = await sendRecorded(
    row,
    database,
    {
      to: payload.candidateEmail,
      subject: withdrawnSubject,
      react: createElement(OfferWithdrawn, {
        candidateName: greetingName(payload.candidateName),
        companyName: payload.companyName,
        companyLogoUrl: branding.logoUrl ?? undefined,
        hideBranding: branding.hideBranding,
        accentColor: branding.primaryColor ?? undefined,
        socialLinks: branding.socialLinks,
        jobTitle: payload.jobTitle,
        locale: recipientLocale,
      }),
      ...(await candidateDeliveryOptions(row, { email: payload.candidateEmail, candidateId })),
    },
    row.actorId,
  );
  if (!delivered) {
    await markFailed(
      row.id,
      "Email provider did not accept the withdrawn-offer email.",
      database,
    );
    return false;
  }
  await markSent(row.id, delivered, database);
  await recordOutboundConversation({
    workspaceId: row.workspaceId,
    toEmail: payload.candidateEmail,
    subject: withdrawnSubject,
    outboxRowId: row.id,
    delivered,
    candidateId,
  });
  return true;
}

async function markSent(
  id: string,
  result: Exclude<Awaited<ReturnType<typeof sendWorkspaceEmail>>, false>,
  database: typeof db = db,
) {
  await database
    .update(emailOutbox)
    .set({
      status: "sent",
      sentAt: new Date(),
      nextRetryAt: null,
      lockedAt: null,
      lockedBy: null,
      lastError: null,
      providerMessageId: result.messageId ?? outboxMessageId(id),
    })
    .where(eq(emailOutbox.id, id));
}

const RETRY_DELAY_SQL = sql.raw(
  `CASE "attempts" ${RETRY_DELAYS_MINUTES.map(
    (minutes, index) => `WHEN ${index + 1} THEN interval '${minutes} minutes'`,
  ).join(" ")} ELSE interval '${RETRY_DELAYS_MINUTES[RETRY_DELAYS_MINUTES.length - 1]} minutes' END`,
);

/**
 * Record a failed attempt. `attempts` was already incremented when the row was
 * claimed, so this only decides between backoff and a terminal failure. The
 * delay grows across `RETRY_DELAYS_MINUTES`; the last failure ends the row as
 * `failed` and tells the sender and the admins.
 */
async function markFailed(id: string, message: string, database: typeof db = db) {
  // A row the provider accepted, or whose outcome is unknown, is never made retryable here.
  if (acceptedInFlight.has(id) || unknownOutcomeInFlight.has(id)) return;
  const detail = sendFailureDetail.get(id);
  sendFailureDetail.delete(id);
  const [updated] = await database
    .update(emailOutbox)
    .set({
      lastError: sanitizeDeliveryError(detail ? `${message} ${detail}` : message),
      nextRetryAt: sql`CASE
        WHEN ${emailOutbox.attempts} >= ${MAX_ATTEMPTS} THEN NULL
        ELSE now() + (${RETRY_DELAY_SQL})
      END`,
      status: sql`CASE
        WHEN ${emailOutbox.attempts} >= ${MAX_ATTEMPTS} THEN 'failed'::text
        ELSE 'pending'::text
      END`,
      lockedAt: null,
      lockedBy: null,
    })
    .where(eq(emailOutbox.id, id))
    .returning({
      id: emailOutbox.id,
      workspaceId: emailOutbox.workspaceId,
      kind: emailOutbox.kind,
      payload: emailOutbox.payload,
      actorId: emailOutbox.actorId,
      status: emailOutbox.status,
      lastError: emailOutbox.lastError,
    });
  if (updated?.status === "failed") await alertPermanentFailure(updated);
}

async function markStale(id: string, message: string, database: typeof db = db) {
  const [updated] = await database
    .update(emailOutbox)
    .set({
      status: "failed",
      lastError: sanitizeDeliveryError(message),
      nextRetryAt: null,
      lockedAt: null,
      lockedBy: null,
    })
    .where(eq(emailOutbox.id, id))
    .returning({
      id: emailOutbox.id,
      workspaceId: emailOutbox.workspaceId,
      kind: emailOutbox.kind,
      payload: emailOutbox.payload,
      actorId: emailOutbox.actorId,
      lastError: emailOutbox.lastError,
    });
  if (updated) await alertPermanentFailure(updated);
}

/**
 * Closes a row whose announcement is no longer true (the candidate moved on, the
 * rejection was undone). `cancelled` is terminal, is never claimed again and
 * raises no failure alert: nothing went wrong, the email simply must not go out.
 */
async function cancelOutOfDate(row: OutboxRow, note: string, database: typeof db): Promise<"skipped"> {
  await database
    .update(emailOutbox)
    .set({
      status: "cancelled",
      lastError: note,
      nextRetryAt: null,
      lockedAt: null,
      lockedBy: null,
    })
    .where(eq(emailOutbox.id, row.id));
  log.info({ outboxRowId: row.id, kind: row.kind }, "email not sent: no longer applicable");
  return "skipped";
}
