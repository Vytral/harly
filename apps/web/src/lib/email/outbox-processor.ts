import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";

import { candidates, db, emailOutbox, offers } from "@harly/db";
import { resolveEmailLocale } from "@harly/config/email-locale";
import { DeliveryOutcomeUnknownError } from "@harly/emails";

import { isSampleEmailAddress } from "@/features/sample-data/constants";
import { sendWorkspaceEmail, type SendEmailOptions } from "@/lib/email";
import { MAX_DELIVERY_ATTEMPTS, RETRY_DELAYS_MINUTES } from "@/lib/email/backoff";
import { sanitizeDeliveryError } from "@/lib/email/delivery-warning";
import { OUTBOX_KINDS } from "@/lib/email/kinds";
import { outboxSubjectColumns } from "@/lib/email/outbox-subject";
import { log } from "@/lib/email/kinds/shared";
import type { CandidateRecipient, OutboxContext, OutboxKind, OutboxRow } from "@/lib/email/kinds/define";
import { automatedCandidateMail } from "@/lib/email/candidate-sender";
import { outboxMessageId } from "@/lib/email/message-id";
import { resolveCandidateReplyTo } from "@/lib/email/reply-to";
import {
  findBlockingSuppression,
  suppressionNote,
  type SuppressionReason,
} from "@/lib/email/suppression";
import { mayStillEmailMember, TEAM_EMAIL_KINDS } from "@/features/comms/team-email-access";
import { unsubscribeHeaders } from "@/lib/email/unsubscribe-token";
import { notifyEmailDeliveryProblem } from "@/server/notify/inbox";
import { announceDeliveryFailure } from "@/server/events/product-events";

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
      ...automatedCandidateMail(row.kind, row.payload),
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
  reason: SuppressionReason,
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
  }, false);
  return false;
}

async function alertPermanentFailure(
  row: {
    id: string;
    workspaceId: string;
    kind: string;
    payload: unknown;
    actorId: string | null;
    lastError: string | null;
  },
  /** False when nothing was sent because the address is suppressed: no new episode. */
  attempted = true,
): Promise<void> {
  if (OUTBOX_KINDS.get(row.kind)?.silentFailure) return;
  if (attempted) {
    await announceDeliveryFailure({ workspaceId: row.workspaceId, outboxId: row.id, problem: "failed" });
  }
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

/** Addresses readable from the payload alone. Offer kinds resolve their candidate at delivery. */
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
    const definition = OUTBOX_KINDS.get(row.kind);
    if (!definition) {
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
    if (definition.suppression) {
      const blocked = await findBlockingSuppression(
        row.workspaceId,
        payloadRecipientEmails(row),
        definition.suppression,
      );
      if (blocked) return failSuppressed(row, blocked.reason, database);
    }
    const context = outboxContext(row, database, definition);
    if (TEAM_EMAIL_KINDS.has(row.kind) && !(await mayStillEmailMember(row, database))) {
      return await context.cancel("The member may no longer receive it.");
    }
    return await definition.run(context);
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

/** The writes a kind may make, all tied to its claimed row. */
function outboxContext(row: OutboxRow, database: typeof db, definition: OutboxKind): OutboxContext {
  return {
    row,
    database,
    send: (options, actorUserId) => sendRecorded(row, database, options, actorUserId),
    markSent: (delivered) => markSent(row.id, delivered, database),
    fail: async (message) => {
      await markFailed(row.id, message, database);
      return false;
    },
    stale: async (message) => {
      await markStale(row.id, message, database);
      return false;
    },
    cancel: (note) => cancelOutOfDate(row, note, database),
    skipSampleRecipient: () => skipAsSampleRecipient(row, database),
    failSuppressed: (reason) => failSuppressed(row, reason, database),
    candidateOptions: (recipient) => candidateDeliveryOptions(row, definition, recipient),
    options: () => deliveryOptions(row),
  };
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
  const subject = await outboxSubjectColumns(
    { workspaceId, kind, payload, dedupeKey: resolvedDedupeKey },
    database,
  );
  const [row] = await database
    .insert(emailOutbox)
    .values({
      workspaceId,
      kind,
      payload: snapshotPayload,
      ...subject,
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
  const recipientKey = OUTBOX_KINDS.get(kind)?.localeRecipient;
  if (!recipientKey) return payload;
  const target = recipientKey(payload);

  let preferredEmailLocale: string | null | undefined;
  if (target && "offerId" in target) {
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
      .where(and(eq(offers.workspaceId, workspaceId), eq(offers.id, target.offerId)))
      .limit(1);
    preferredEmailLocale = recipient?.preferredEmailLocale;
  } else if (target) {
    const [recipient] = await database
      .select({ preferredEmailLocale: candidates.preferredEmailLocale })
      .from(candidates)
      .where(
        and(
          eq(candidates.workspaceId, workspaceId),
          sql`lower(${candidates.email}) = ${target.email.trim().toLowerCase()}`,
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
  definition: OutboxKind,
  recipient: CandidateRecipient,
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
    headers: definition.suppression === "bulk"
      ? {
          ...base.headers,
          ...unsubscribeHeaders({ workspaceId: row.workspaceId, email: recipient.email }),
        }
      : base.headers,
  };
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
