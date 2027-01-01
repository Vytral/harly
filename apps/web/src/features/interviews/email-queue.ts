import "server-only";

import { randomUUID } from "node:crypto";

import { and, desc, eq, gte, lt, sql } from "drizzle-orm";

import {
  db,
  emailOutbox,
  interviewInvitations,
  user as authUsers,
  workspaceSettings,
} from "@harly/db";

import { getTranslations } from "@/i18n/server";

import { createLogger } from "@/lib/logger";
import type { LabelTranslator } from "@/features/interviews/shared";
import { emailDeliveryWarning } from "@/lib/email/delivery-warning";
import { withDeliveryBudget } from "@/lib/email/delivery-budget";
import {
  enqueueEmailOutbox,
  processEmailOutbox,
} from "@/lib/email/outbox-processor";
import {
  isValidTimeZone,
  resolveInterviewTimeZone,
} from "@/lib/email/interview-time";

const log = createLogger("interview-email");


export type InterviewEmailKind =
  | "interview.scheduled"
  | "interview.rescheduled"
  | "interview.canceled";

export type InterviewEmailQueueResult = {
  /** `sent` only when the provider accepted the email during this call. */
  status: "sent" | "failed";
  /** Accurate recruiter copy; undefined when the email was sent. */
  warning?: string;
};

/**
 * The zone for the base chain "requested zone, scheduler's profile zone,
 * workspace zone, UTC". Prefer `resolveInterviewZone`, which also honours the
 * original invite's zone; this is its tail and is exported for tests.
 */
export async function resolveInterviewEmailTimeZone(
  requested: string | null | undefined,
  actorUserId?: string | null,
  workspaceId?: string | null,
): Promise<string> {
  // A valid zone from the request needs no profile or workspace read.
  if (isValidTimeZone(requested)) return requested;
  let profileZone: string | null = null;
  if (actorUserId) {
    try {
      const [profile] = await db
        .select({ timezone: authUsers.timezone })
        .from(authUsers)
        .where(eq(authUsers.id, actorUserId))
        .limit(1);
      profileZone = profile?.timezone ?? null;
    } catch (error) {
      log.warn({ error }, "could not read the scheduler's time zone");
    }
  }
  let workspaceZone: string | null = null;
  if (workspaceId && !isValidTimeZone(profileZone)) {
    try {
      const [settings] = await db
        .select({ timezone: workspaceSettings.timezone })
        .from(workspaceSettings)
        .where(eq(workspaceSettings.organizationId, workspaceId))
        .limit(1);
      workspaceZone = settings?.timezone ?? null;
    } catch (error) {
      log.warn({ error }, "could not read the workspace time zone");
    }
  }
  return resolveInterviewTimeZone(requested, profileZone, workspaceZone);
}

/**
 * THE interview time zone resolver. Candidate emails, the in-app text and the
 * calendar / video-provider events all use it, so they always agree. Order:
 *   1. the interview's own zone: for a reschedule or cancel, the zone the
 *      original invite was sent in (the candidate keeps one zone per interview);
 *   2. for a new invite, the candidate's own zone when it is known, then the
 *      zone from the scheduling request;
 *   3. the scheduler's profile zone;
 *   4. the workspace time zone (Settings > Company);
 *   5. UTC.
 * A new invite starts at step 2.
 */
export async function resolveInterviewZone(input: {
  workspaceId: string;
  kind: InterviewEmailKind;
  interviewId?: string | null;
  requested?: string | null;
  /** The candidate's own zone (`candidates.timezone`), when known. */
  candidateTimeZone?: string | null;
  actorId?: string | null;
  database?: typeof db;
}): Promise<string> {
  // On a self-booked interview the zone the candidate last picked a time in wins:
  // they may have moved it from somewhere else.
  if (input.kind !== "interview.scheduled" && input.interviewId) {
    const chosen = await bookingTimeZone(input.workspaceId, input.interviewId, input.database);
    if (chosen) return chosen;
  }
  const original =
    input.kind !== "interview.scheduled" && input.interviewId
      ? await resolveOriginalInviteTimeZone(input.workspaceId, input.interviewId, input.database)
      : null;
  if (original) return original;
  if (input.kind === "interview.scheduled" && isValidTimeZone(input.candidateTimeZone)) {
    return input.candidateTimeZone;
  }
  return (
    (await resolveInterviewEmailTimeZone(
      input.requested,
      input.actorId,
      input.workspaceId,
    ))
  );
}

/** The zone the candidate chose a time in, when they booked the interview themselves. */
async function bookingTimeZone(
  workspaceId: string,
  interviewId: string,
  database: typeof db = db,
): Promise<string | null> {
  try {
    const [booking] = await database
      .select({ timeZone: interviewInvitations.candidateTimeZone })
      .from(interviewInvitations)
      .where(
        and(
          eq(interviewInvitations.workspaceId, workspaceId),
          eq(interviewInvitations.interviewId, interviewId),
        ),
      )
      .limit(1);
    return isValidTimeZone(booking?.timeZone) ? booking.timeZone : null;
  } catch (error) {
    log.warn({ error, interviewId }, "could not read the booking's time zone");
    return null;
  }
}

/**
 * The zone the original invite was sent in, read from its outbox payload.
 * Reschedule and cancel emails use it so the candidate keeps one zone for the
 * interview. Null for invites queued before zones and interview ids were recorded.
 */
export async function resolveOriginalInviteTimeZone(
  workspaceId: string,
  interviewId: string,
  database: typeof db = db,
): Promise<string | null> {
  try {
    // Bounded by the (workspace_id, dedupe_key) unique index instead of a scan
    // of the whole outbox. Every invite's dedupe key begins with its interview id.
    const range = interviewInviteKeyRange(interviewId);
    const [invite] = await database
      .select({ payload: emailOutbox.payload })
      .from(emailOutbox)
      .where(
        and(
          eq(emailOutbox.workspaceId, workspaceId),
          eq(emailOutbox.kind, "interview.scheduled"),
          gte(emailOutbox.dedupeKey, range.lower),
          lt(emailOutbox.dedupeKey, range.upper),
          sql`${emailOutbox.payload}->>'interviewId' = ${interviewId}`,
        ),
      )
      .orderBy(desc(emailOutbox.createdAt))
      .limit(1);
    const zone = (invite?.payload as { timeZone?: unknown } | null | undefined)?.timeZone;
    return isValidTimeZone(zone) ? zone : null;
  } catch (error) {
    log.warn({ error, interviewId }, "could not read the original invite's time zone");
    return null;
  }
}

/**
 * Durable identity of one interview email. The same action retried reuses the
 * key; an identical re-invite after a cancel has a later `revision` (the
 * interview row's `updatedAt`), so it gets its own email.
 */
export function interviewEmailDedupeKey(input: {
  interviewId: string;
  kind: InterviewEmailKind;
  scheduledAt: string;
  revision: number;
}): string {
  return `interview:${input.interviewId}:${input.kind}:${input.scheduledAt}:${input.revision}`;
}

/**
 * Index range that holds every `interview.scheduled` dedupe key of one
 * interview (see interviewEmailDedupeKey). It only narrows the index scan; the
 * payload check stays exact. The upper bound ends in a letter that sorts after
 * the key's `scheduled` on purpose: a ':' or ';' bound would be compared with
 * the key's punctuation, which some collations (en_US) ignore, and that could
 * exclude real invites.
 */
export function interviewInviteKeyRange(interviewId: string): { lower: string; upper: string } {
  return {
    lower: `interview:${interviewId}:interview.scheduled:`,
    upper: `interview:${interviewId}:interview.schedulee`,
  };
}

/**
 * Queue an interview email and attempt delivery for at most `DELIVERY_BUDGET_MS`.
 * Never throws: the interview change is already saved, so every problem becomes
 * an accurate warning for the recruiter.
 */
export async function queueInterviewEmail(
  workspaceId: string,
  kind: InterviewEmailKind,
  payload: Record<string, unknown> & {
    timeZone?: string | null;
    interviewId?: string;
    /** The interview row's `updatedAt` in epoch ms. */
    revision?: number;
  },
  actorId: string | undefined,
  /** The zone the caller already resolved for the in-app text, so it is not looked up twice. */
  resolvedTimeZone: string | null | undefined,
  /** Server-action translator; warnings are shown to the recruiter. */
  t: LabelTranslator,
): Promise<InterviewEmailQueueResult> {
  let outboxId: string;
  try {
    const interviewId = typeof payload.interviewId === "string" ? payload.interviewId : null;
    const timeZone = isValidTimeZone(resolvedTimeZone)
      ? resolvedTimeZone
      : await resolveInterviewZone({
          workspaceId,
          kind,
          interviewId,
          requested: typeof payload.timeZone === "string" ? payload.timeZone : null,
          actorId,
        });
    const dedupeKey =
      interviewId && typeof payload.revision === "number"
        ? interviewEmailDedupeKey({
            interviewId,
            kind,
            scheduledAt: String(payload.scheduledAt ?? ""),
            revision: payload.revision,
          })
        : randomUUID();
    outboxId = await enqueueEmailOutbox(
      workspaceId,
      kind,
      { ...payload, timeZone },
      dedupeKey,
      actorId,
    );
  } catch (error) {
    log.error(error, "Interview email could not be queued");
    return { status: "failed", warning: t("emailNotQueued") };
  }

  try {
    const outcome = await withDeliveryBudget(
      processEmailOutbox({ ids: [outboxId], workspaceId }),
    );
    if (outcome.timedOut) return { status: "failed", warning: t("emailSlow") };
  } catch (error) {
    // The row exists, so the outbox owns it: it is queued, not lost.
    log.error(error, "Interview email processing failed after it was queued");
    return { status: "failed", warning: t("emailUnconfirmed") };
  }

  try {
    const [state] = await db
      .select({ status: emailOutbox.status })
      .from(emailOutbox)
      .where(eq(emailOutbox.id, outboxId))
      .limit(1);
    if (!state) return { status: "failed", warning: t("emailUnconfirmed") };
    return {
      status: state.status === "sent" ? "sent" : "failed",
      warning: emailDeliveryWarning(
        await getTranslations("server.emailDelivery"),
        (await getTranslations("labels.emailDelivery"))("interviewEmail"),
        [state],
      ),
    };
  } catch (error) {
    log.error(error, "Interview email state could not be read");
    return { status: "failed", warning: t("emailUnconfirmed") };
  }
}

