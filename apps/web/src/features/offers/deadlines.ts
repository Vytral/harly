import "server-only";

import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";

import {
  activityEvents,
  applications,
  db,
  documentAssociations,
  documents,
  offers,
  workspaceSettings,
  type Offer,
} from "@harly/db";

import { settleOfferRequests } from "@/features/candidate-requests/state";
import { getTranslations } from "@/i18n/server";
import { createLocalizedPortalNotification } from "@/features/portal/notify";
import { enqueueEmailOutbox, processEmailOutbox } from "@/lib/email/outbox-processor";
import { isSignableNativeFieldsSnapshot, type NativeSnapshotField } from "@/lib/esign/native/fields";
import {
  ensureNativeOfferEnvelope,
  getOrCreateNativeOfferDocument,
} from "@/lib/esign/native/offer-signing";
import { revokeProviderSubmission } from "@/lib/esign/offer-cycle";
import { OFFER_LETTER_TARGET_TYPE } from "@harly/db/document-targets";
import { createOfferEnvelope } from "@/lib/esign/offer-signing";
import { getWorkspaceEsignStatus } from "@/lib/esign/config";
import { createLogger } from "@/lib/logger";
import { assertOfferTerms, getWorkspaceTimeZone } from "./core";
import { getOfferRecord, OfferLifecycleError, type OfferRecord, signingFailureCode } from "./lifecycle";
import {
  isCandidateReminderDue,
  OFFER_EXPIRY_WARNING_MS,
} from "./deadline-rules";
import { notifyOfferFollowers } from "./notify";
import { voidOfferSigningCycle } from "./signing-cycle";
import { persistOfferEvent, publishOfferEvents } from "./events";

const log = createLogger("offer-deadlines");

const BATCH_SIZE = 100;
const DEFAULT_REMINDER_CADENCE_DAYS = 3;
const DEFAULT_MAX_REMINDERS = 3;

// ---------------------------------------------------------------------------
// Expiry
// ---------------------------------------------------------------------------

/**
 * Mark every sent offer whose respond-by deadline passed as `expired`, close
 * its signing cycle and tell the recruiter. A signature that completed before
 * the deadline is applied by its own path (decision time is evaluated at the
 * signing moment), so the row lock plus the status check here are enough to
 * keep the two from fighting.
 */
export async function expireDueOffers(now = new Date()): Promise<number> {
  const due = await db
    .select({ id: offers.id, workspaceId: offers.workspaceId })
    .from(offers)
    .where(
      and(eq(offers.status, "sent"), isNotNull(offers.expiresAt), lt(offers.expiresAt, now)),
    )
    .orderBy(asc(offers.expiresAt))
    .limit(BATCH_SIZE);

  let expired = 0;
  for (const { id, workspaceId } of due) {
    try {
      if (await expireOffer(workspaceId, id, now)) expired += 1;
    } catch (error) {
      log.error({ error, offerId: id }, "could not expire the offer");
    }
  }
  return expired;
}

async function expireOffer(workspaceId: string, offerId: string, now: Date): Promise<boolean> {
  const t = await getTranslations("server.offers.actions");
  const result = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(offers)
      .set({ status: "expired", decidedAt: now, decisionSource: "expiry", updatedAt: now })
      .where(
        and(
          eq(offers.workspaceId, workspaceId),
          eq(offers.id, offerId),
          eq(offers.status, "sent"),
          lt(offers.expiresAt, now),
        ),
      )
      .returning();
    if (!updated) return null;
    const cycle = await voidOfferSigningCycle(tx, { workspaceId, offerId, reason: "offer_expired" });
    await tx.insert(activityEvents).values({
      workspaceId,
      actorId: null,
      entityType: "application",
      entityId: updated.applicationId,
      type: "offer.expired",
      metadata: { title: updated.title },
    });
    await notifyOfferFollowers({
      database: tx,
      workspaceId,
      offer: updated,
      type: "offer.expired",
      title: t("expiryNotice.expired", { title: updated.title }),
      copy: { key: "offerExpired", values: { offerTitle: updated.title } },
      dedupeKey: `offer:${updated.id}:expired`,
    });
    const expiredEvent = await persistOfferEvent(tx, "offer.expired", updated, {
      extra: { reason: "expiry" },
    });
    return { updated, cycle, expiredEvent };
  });
  if (!result) return false;
  await publishOfferEvents([result.expiredEvent]).catch((error) =>
    log.error({ error, offerId }, "offer.expired follow-up failed after commit"),
  );
  await revokeProviderSubmission({
    workspaceId,
    submissionId: result.cycle.providerSubmissionId,
    envelopeId: result.cycle.envelopeId,
  });
  return true;
}

/** Warn the recruiter once when a sent offer is within 48 hours of its deadline. */
export async function warnExpiringOffers(now = new Date()): Promise<number> {
  const soon = await db
    .select()
    .from(offers)
    .where(
      and(
        eq(offers.status, "sent"),
        isNull(offers.expiryWarningSentAt),
        isNotNull(offers.expiresAt),
        lte(offers.expiresAt, new Date(now.getTime() + OFFER_EXPIRY_WARNING_MS)),
        gt(offers.expiresAt, now),
      ),
    )
    .limit(BATCH_SIZE);

  const t = await getTranslations("server.offers.actions");
  let warned = 0;
  for (const offer of soon) {
    try {
      const [marked] = await db
        .update(offers)
        .set({ expiryWarningSentAt: now })
        .where(and(eq(offers.id, offer.id), isNull(offers.expiryWarningSentAt), eq(offers.status, "sent")))
        .returning({ id: offers.id });
      if (!marked) continue;
      await notifyOfferFollowers({
        workspaceId: offer.workspaceId,
        offer,
        type: "offer.expiring",
        title: t("expiryNotice.expiring", { title: offer.title }),
        copy: { key: "offerExpiringSoon", values: { offerTitle: offer.title } },
        dedupeKey: `offer:${offer.id}:expiring:${offer.expiresAt?.toISOString()}`,
      });
      warned += 1;
    } catch (error) {
      log.error({ error, offerId: offer.id }, "could not warn about the offer deadline");
    }
  }
  return warned;
}

// ---------------------------------------------------------------------------
// Candidate reminders
// ---------------------------------------------------------------------------

/** Send the candidate a reminder for every offer whose cadence is due. */
export async function remindCandidatesAboutOffers(now = new Date()): Promise<number> {
  const candidatesDue = await db
    .select({
      offer: offers,
      cadenceDays: workspaceSettings.signatureReminderCadenceDays,
      maxReminders: workspaceSettings.signatureMaxReminders,
    })
    .from(offers)
    .innerJoin(applications, and(eq(applications.id, offers.applicationId), eq(applications.status, "active")))
    .leftJoin(workspaceSettings, eq(workspaceSettings.organizationId, offers.workspaceId))
    .where(
      and(
        eq(offers.status, "sent"),
        or(isNull(offers.expiresAt), gt(offers.expiresAt, now)),
        // Everything isCandidateReminderDue() checks is applied here too, so the
        // LIMIT only ever counts offers that are actually due. Offers that are
        // out of reminders, have reminders off or are not due yet cannot fill the
        // batch and starve newer offers.
        sql`coalesce(${workspaceSettings.signatureReminderCadenceDays}, ${DEFAULT_REMINDER_CADENCE_DAYS}) > 0`,
        sql`${offers.reminderCount} < coalesce(${workspaceSettings.signatureMaxReminders}, ${DEFAULT_MAX_REMINDERS})`,
        sql`coalesce(${offers.lastReminderAt}, ${offers.sentAt}) is not null`,
        sql`coalesce(${offers.lastReminderAt}, ${offers.sentAt})
          + coalesce(${workspaceSettings.signatureReminderCadenceDays}, ${DEFAULT_REMINDER_CADENCE_DAYS}) * interval '24 hours'
          <= ${now.toISOString()}::timestamptz`,
      ),
    )
    .orderBy(sql`coalesce(${offers.lastReminderAt}, ${offers.sentAt}) asc`)
    .limit(BATCH_SIZE);

  let sent = 0;
  for (const row of candidatesDue) {
    const policy = {
      cadenceDays: row.cadenceDays ?? DEFAULT_REMINDER_CADENCE_DAYS,
      maxReminders: row.maxReminders ?? DEFAULT_MAX_REMINDERS,
    };
    if (
      !isCandidateReminderDue({
        now,
        sentAt: row.offer.sentAt,
        lastReminderAt: row.offer.lastReminderAt,
        reminderCount: row.offer.reminderCount,
        expiresAt: row.offer.expiresAt,
        policy,
      })
    ) {
      continue;
    }
    try {
      if (await sendCandidateReminder(row.offer, "reminder", now)) sent += 1;
    } catch (error) {
      log.error({ error, offerId: row.offer.id }, "could not remind the candidate");
    }
    if (sent >= BATCH_SIZE) break;
  }
  return sent;
}

async function sendCandidateReminder(
  offer: Offer,
  variant: "reminder" | "deadlineExtended",
  now: Date,
): Promise<boolean> {
  // Claim the slot first so overlapping cron runs cannot send it twice.
  const [claimed] = await db
    .update(offers)
    .set({
      lastReminderAt: now,
      reminderCount: variant === "reminder" ? offer.reminderCount + 1 : 0,
      updatedAt: now,
    })
    .where(
      and(
        eq(offers.id, offer.id),
        eq(offers.status, "sent"),
        eq(offers.reminderCount, offer.reminderCount),
      ),
    )
    .returning({ id: offers.id });
  if (!claimed) return false;

  await createLocalizedPortalNotification({
    workspaceId: offer.workspaceId,
    candidateId: offer.candidateId,
    type: variant === "reminder" ? "offer.reminder" : "offer.deadline_extended",
    params: { offerTitle: offer.title },
    href: `/portal/applications/${offer.applicationId}`,
    metadata: { applicationId: offer.applicationId },
  }).catch((error: unknown) => log.error({ error }, "offer reminder: portal notification failed"));

  const outboxId = await enqueueEmailOutbox(
    offer.workspaceId,
    "offer.reminder",
    { offerId: offer.id, variant },
    `offer:${offer.id}:${variant}:${now.toISOString()}`,
    offer.createdById,
  );
  await processEmailOutbox({ ids: [outboxId], workspaceId: offer.workspaceId });
  return true;
}

// ---------------------------------------------------------------------------
// Extend the deadline
// ---------------------------------------------------------------------------

/**
 * Move the respond-by date of a sent (or just expired) offer without creating
 * a new one. The letter and signature request are rebuilt for the new date,
 * the reminder cycle restarts, and the candidate is told.
 */
export async function extendOfferDeadline(input: {
  workspaceId: string;
  actorUserId: string;
  offerId: string;
  expiresAt: Date;
  /** Runs in the transaction that moves the date; a throw keeps the old date. */
  onExtend?: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<void>;
}): Promise<OfferRecord> {
  const { workspaceId, actorUserId } = input;
  const offer = await getOfferRecord(workspaceId, input.offerId);
  if (!offer) throw new OfferLifecycleError("offerNotFound");
  if (offer.status !== "sent" && offer.status !== "expired") {
    throw new OfferLifecycleError("notSent");
  }

  const terms = assertOfferTerms(
    {
      salaryAmount: offer.salaryAmount,
      currency: offer.currency,
      salaryPeriod: offer.salaryPeriod,
      startDate: offer.startDate,
      expiresAt: input.expiresAt,
    },
    { timeZone: await getWorkspaceTimeZone(workspaceId) },
  );
  if (!terms.ok) throw new OfferDeadlineError(terms.code, terms.message);
  if (offer.expiresAt && input.expiresAt.getTime() <= offer.expiresAt.getTime() && offer.status === "sent") {
    throw new OfferDeadlineError("notLater", "The new respond-by date must be later than the current one.");
  }

  const [application] = await db
    .select({ status: applications.status })
    .from(applications)
    .where(and(eq(applications.workspaceId, workspaceId), eq(applications.id, offer.applicationId)))
    .limit(1);
  if (!application || application.status !== "active") {
    throw new OfferLifecycleError("applicationNotActive");
  }

  const prospective: Offer = { ...offer, expiresAt: input.expiresAt };
  await refreshSigningForNewDeadline(workspaceId, prospective, offer);

  // A signature request was rebuilt for this offer as it was read: if it expired
  // meanwhile, expiry voided the new request too, so the member has to try again.
  const from: Offer["status"][] = offer.esignSubmissionId ? [offer.status] : ["sent", "expired"];
  const now = new Date();
  const updated = await db.transaction(async (tx) => {
    // Held against a rejection landing while the date moves (same order as a decision).
    const [locked] = await tx
      .select({ status: applications.status })
      .from(applications)
      .where(and(eq(applications.workspaceId, workspaceId), eq(applications.id, offer.applicationId)))
      .for("share")
      .limit(1);
    if (locked?.status !== "active") throw new OfferLifecycleError("applicationNotActive");
    const [row] = await tx
      .update(offers)
      .set({
        expiresAt: input.expiresAt,
        status: "sent",
        decidedAt: null,
        decisionSource: null,
        reminderCount: 0,
        lastReminderAt: now,
        expiryWarningSentAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(offers.workspaceId, workspaceId),
          eq(offers.id, offer.id),
          inArray(offers.status, from),
        ),
      )
      .returning();
    if (!row) throw new OfferLifecycleError("offerChanged");
    await input.onExtend?.(tx);
    await settleOfferRequests(tx, { workspaceId, offerIds: [offer.id], change: "extended", actorUserId });
    return row;
  });

  await db.insert(activityEvents).values({
    workspaceId,
    actorId: actorUserId,
    entityType: "application",
    entityId: offer.applicationId,
    type: "offer.deadline_extended",
    metadata: {
      title: offer.title,
      from: offer.expiresAt?.toISOString() ?? null,
      to: input.expiresAt.toISOString(),
    },
  });

  await sendCandidateReminder({ ...updated, reminderCount: 0 }, "deadlineExtended", new Date()).catch(
    (error: unknown) => log.error({ error, offerId: offer.id }, "deadline notice failed"),
  );
  return (await getOfferRecord(workspaceId, offer.id)) ?? { ...updated, updatedAtVersion: updated.updatedAt.toISOString() };
}

/** A rule that refuses the new deadline; carries the terms rule code. */
export class OfferDeadlineError extends Error {
  constructor(
    readonly code: "respondByAfterStart" | "respondByInPast" | "currencyInvalid" | "currencyNeedsSalary" | "notLater",
    message: string,
  ) {
    super(message);
  }
}

/**
 * Rebuild the letter and signature request for the new deadline. The old
 * request is voided first (so the candidate cannot sign the old text), then a
 * new one is made from the same layout.
 */
async function refreshSigningForNewDeadline(
  workspaceId: string,
  prospective: Offer,
  current: Offer,
) {
  const channel = (await getWorkspaceEsignStatus(workspaceId)).offerSignatureChannel;
  if (channel === "esign" && current.esignSubmissionId) {
    try {
      await createOfferEnvelope({ workspaceId, offer: prospective });
    } catch (error) {
      log.error({ error, offerId: current.id }, "extend: DocuSeal submission creation failed");
      throw new OfferLifecycleError(signingFailureCode(error));
    }
    return;
  }
  if (channel !== "native" || !current.esignSubmissionId) return;

  const [letter] = await db
    .select({ fieldsSnapshot: documents.fieldsSnapshot })
    .from(documentAssociations)
    .innerJoin(documents, eq(documents.id, documentAssociations.documentId))
    .where(
      and(
        eq(documentAssociations.workspaceId, workspaceId),
        eq(documentAssociations.targetType, OFFER_LETTER_TARGET_TYPE),
        eq(documentAssociations.targetId, current.id),
      ),
    )
    .limit(1);
  const carry = isSignableNativeFieldsSnapshot(letter?.fieldsSnapshot)
    ? (letter.fieldsSnapshot as NativeSnapshotField[])
    : null;
  try {
    const prepared = await getOrCreateNativeOfferDocument({
      workspaceId,
      offer: prospective,
      carryFields: carry,
      regenerate: true,
    });
    if (!prepared || !isSignableNativeFieldsSnapshot(prepared.fieldsSnapshot)) {
      throw new OfferLifecycleError("signatureFieldRequired");
    }
    const latest = (await getOfferRecord(workspaceId, current.id)) ?? prospective;
    await ensureNativeOfferEnvelope({
      workspaceId,
      offer: latest,
      documentId: prepared.documentId,
      fieldsSnapshot: prepared.fieldsSnapshot,
    });
  } catch (error) {
    if (error instanceof OfferLifecycleError) throw error;
    log.error({ error, offerId: current.id }, "extend: native signature request failed");
    throw new OfferLifecycleError("letterFailed");
  }
}
