import "server-only";

import { and, eq } from "drizzle-orm";

import {
  activityEvents,
  applications,
  offers,
  signatureEnvelopes,
  type Offer,
} from "@harly/db";

import { getTranslations } from "@/i18n/server";
import { hasRecordedSignature } from "@/lib/esign/offer-signature-state";
import {
  applyTransitionInTx,
  finishTransitionEffects,
  type AppliedTransition,
} from "@/features/applications/transitions";
import { settleOfferRequests } from "@/features/candidate-requests/state";
import { getOfferRecipient, offerHasExpired } from "./core";
import {
  persistOfferEvent,
  publishOfferEvents,
  type PersistedOfferEvent,
} from "./events";
import { notifyOfferFollowers } from "./notify";
import type {
  OfferDecisionSource,
  OfferDeclineReasonCode,
} from "./shared";
import {
  voidOfferSigningCycle,
  type VoidedSigningCycle,
} from "./signing-cycle";

/**
 * The single offer-decision transition (sent -> accepted | declined), shared
 * by the dashboard action (`decideOffer`) and the REST API
 * (`decideOfferForApi`). Both callers used to carry their own copy and the
 * copies drifted; keep every rule below in this one place.
 *
 * Rules:
 *  - The application row is locked FOR UPDATE before anything is written, so
 *    two concurrent decisions (or a decision racing a reject/withdraw) are
 *    serialized instead of interleaving.
 *  - The hire guard always applies when accepting: the application must still
 *    be `active`. Otherwise accepting would silently revive a rejected or
 *    withdrawn candidacy or overwrite a competing decision. The whole
 *    transaction is rolled back (the offer is not marked accepted).
 *  - Accepting hires through the application-transition core
 *    (`applyTransitionInTx`), exactly like any other hire: stage history, the
 *    `application.stage_changed` / `application.status_changed` /
 *    `application.hired` events, the candidate's other applications withdrawn,
 *    open offers closed and the job closed when its openings are filled. The
 *    offer adds `via: "offer"` to the activity and its id and title to the
 *    hired event.
 *  - The offer.accepted / offer.declined activity row and the hiring-team
 *    notification are written inside the same transaction as the offer
 *    mutation, so every path (dashboard, REST, MCP, portal, DocuSeal, native
 *    signing, reconciliation) behaves the same.
 *  - A manual decision closes the signing cycle (envelope voided, letter no
 *    longer "pending signature"); a decision that comes FROM the signature does
 *    not.
 *  - Expiry is evaluated at `decidedAt` (the moment the candidate signed), not
 *    when a webhook or cron happens to run.
 *
 * Callers run `completeOfferDecision` (or `finishTransitionEffects` with
 * `decided.hire.effects`) after the transaction commits.
 */

export type OfferDecision = "accepted" | "declined";

export type OfferDecisionErrorCode =
  | "offerChanged"
  | "offerExpired"
  | "offerSigned"
  | "applicationNotFound"
  | "applicationNotActive"
  | "applicationChanged";

/** A rule that refuses the decision; callers map `code` to their own error type. */
export class OfferDecisionError extends Error {
  constructor(readonly code: OfferDecisionErrorCode) {
    super(code);
  }
}

type Tx = Parameters<Parameters<typeof import("@harly/db").db.transaction>[0]>[0];

/** Decisions that come from the candidate's own signature keep the envelope. */
const SIGNATURE_SOURCES: readonly OfferDecisionSource[] = [
  "docuseal",
  "native_signature",
  "reconciliation",
];

export type OfferDecisionResult = {
  offer: Offer;
  /** The `offer.accepted` / `offer.declined` event, published after commit. */
  offerEvent: PersistedOfferEvent;
  /** The hire the acceptance made; null for a decline. Its effects publish after commit. */
  hire: AppliedTransition | null;
  /** Provider submission to archive after commit (manual decisions only). */
  signingCycle: VoidedSigningCycle | null;
  /** Who is recorded as the actor on the post-commit events (null: the candidate). */
  actorUserId: string | null;
};

export async function applyOfferDecision(
  tx: Tx,
  input: {
    workspaceId: string;
    /** The user who decided; null when the candidate's signature did. */
    actorUserId: string | null;
    offer: Pick<
      Offer,
      "id" | "applicationId" | "candidateId" | "jobId" | "title" | "createdById"
    >;
    decision: OfferDecision;
    source: OfferDecisionSource;
    /** When the decision happened (signature time). Defaults to now. */
    decidedAt?: Date;
    declineReasonCode?: OfferDeclineReasonCode | null;
    declineReason?: string | null;
    /** The automation run that caused this decision, so its events chain. */
    automationParentRunId?: string;
  },
): Promise<OfferDecisionResult> {
  const { workspaceId, actorUserId, offer, decision, source } = input;
  const decidedAt = input.decidedAt ?? new Date();
  // Lock the application first (accept only: a decline never touches it) so
  // every writer takes the locks in the same order.
  let application:
    | { id: string; status: string; currentStageId: string | null }
    | undefined;
  if (decision === "accepted") {
    [application] = await tx
      .select({
        id: applications.id,
        status: applications.status,
        currentStageId: applications.currentStageId,
      })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, workspaceId),
          eq(applications.id, offer.applicationId),
        ),
      )
      .for("update")
      .limit(1);
    if (!application) throw new OfferDecisionError("applicationNotFound");
    if (application.status !== "active") {
      throw new OfferDecisionError("applicationNotActive");
    }
  }

  const [current] = await tx
    .select({
      status: offers.status,
      expiresAt: offers.expiresAt,
      envelopeId: offers.signatureEnvelopeRefId,
    })
    .from(offers)
    .where(and(eq(offers.workspaceId, workspaceId), eq(offers.id, offer.id)))
    .for("update")
    .limit(1);
  if (!current || current.status !== "sent") {
    throw new OfferDecisionError("offerChanged");
  }
  // Past its respond-by date an offer takes no answer from the candidate
  // (accept or decline in the portal). A recruiter may still record a decline
  // that came in late; an acceptance always needs a live offer.
  if (
    (decision === "accepted" || source === "portal") &&
    offerHasExpired(current.expiresAt, decidedAt)
  ) {
    throw new OfferDecisionError("offerExpired");
  }

  // The webhook may be recording the signature right now. Holding the envelope
  // makes the two take turns, so a signed offer is never also declined.
  if (decision === "declined" && source === "portal" && current.envelopeId) {
    await tx
      .select({ id: signatureEnvelopes.id })
      .from(signatureEnvelopes)
      .where(eq(signatureEnvelopes.id, current.envelopeId))
      .for("update");
    if (await hasRecordedSignature(workspaceId, current.envelopeId, tx)) {
      throw new OfferDecisionError("offerSigned");
    }
  }

  const [updated] = await tx
    .update(offers)
    .set({
      status: decision,
      decidedAt,
      decisionSource: source,
      declineReasonCode:
        decision === "declined" ? (input.declineReasonCode ?? null) : null,
      declineReason:
        decision === "declined" ? (input.declineReason?.trim() || null) : null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(offers.workspaceId, workspaceId),
        eq(offers.id, offer.id),
        eq(offers.status, "sent"),
      ),
    )
    .returning();
  if (!updated) throw new OfferDecisionError("offerChanged");
  await settleOfferRequests(tx, {
    workspaceId,
    offerIds: [offer.id],
    change: decision,
    actorUserId,
  });

  const offerEvent = await persistOfferEvent(
    tx,
    decision === "accepted" ? "offer.accepted" : "offer.declined",
    updated,
    {
      actorUserId,
      automationParentRunId: input.automationParentRunId,
      // A signature is the candidate's own act, whoever sent the document.
      causedByPerson: SIGNATURE_SOURCES.includes(source),
      extra: { source },
    },
  );

  const signingCycle = SIGNATURE_SOURCES.includes(source)
    ? null
    : await voidOfferSigningCycle(tx, {
        workspaceId,
        offerId: offer.id,
        reason: `offer_${decision}`,
      });

  let hire: AppliedTransition | null = null;
  if (decision === "accepted" && application) {
    hire = await applyTransitionInTx(tx, {
      workspaceId,
      applicationId: application.id,
      actorUserId,
      transition: { kind: "hire" },
      extras: {
        activity: { via: "offer", offerId: offer.id, source },
        hiredPayload: { offer: { id: offer.id, title: offer.title } },
      },
      automationRunId: input.automationParentRunId,
    });
    // The application was active under our lock, so a hire that changed nothing
    // means another writer got there first.
    if (!hire.changed) throw new OfferDecisionError("applicationChanged");
  }

  // Audit log inside the tx so it is atomic with the decision mutation.
  await tx.insert(activityEvents).values({
    workspaceId,
    actorId: actorUserId,
    entityType: "application",
    entityId: offer.applicationId,
    type: decision === "accepted" ? "offer.accepted" : "offer.declined",
    metadata: {
      title: offer.title,
      source,
      ...(decision === "declined" && input.declineReasonCode
        ? { reasonCode: input.declineReasonCode }
        : {}),
    },
  });

  await notifyDecision(tx, {
    workspaceId,
    actorUserId,
    offer,
    decision,
    reason: input.declineReason ?? null,
  });

  return {
    offer: updated,
    offerEvent,
    hire,
    signingCycle,
    actorUserId,
  };
}

async function notifyDecision(
  tx: Tx,
  input: {
    workspaceId: string;
    actorUserId: string | null;
    offer: Pick<Offer, "id" | "candidateId" | "jobId" | "title" | "createdById">;
    decision: OfferDecision;
    reason: string | null;
  },
) {
  const t = await getTranslations("server.offers.actions");
  const recipient = await getOfferRecipient(
    input.workspaceId,
    input.offer.candidateId,
  );
  await notifyOfferFollowers({
    database: tx,
    workspaceId: input.workspaceId,
    offer: input.offer,
    actorId: input.actorUserId,
    type: input.decision === "accepted" ? "offer.accepted" : "offer.declined",
    title: t("hiringTeamTitle", {
      decision: t(`decisions.${input.decision}`),
      title: input.offer.title,
    }),
    body: recipient?.firstName ?? t("candidateFallback"),
    copy: {
      key: input.decision === "accepted" ? "offerAccepted" : "offerDeclined",
      values: { offerTitle: input.offer.title },
    },
    dedupeKey: `offer:${input.offer.id}:${input.decision}`,
  });
}

/**
 * Post-commit work shared by every decision path: publish the hire's events and
 * webhooks, the siblings' withdrawals, e-sign revocations and the job's
 * auto-close. Failures are the caller's to log; the decision itself is already
 * durable.
 */
export async function completeOfferDecision(input: {
  workspaceId: string;
  decided: OfferDecisionResult;
}): Promise<void> {
  const { workspaceId, decided } = input;
  await publishOfferEvents([decided.offerEvent]);
  if (!decided.hire) return;
  await finishTransitionEffects({
    workspaceId,
    actorUserId: decided.actorUserId,
    effects: [decided.hire.effects],
  });
}
