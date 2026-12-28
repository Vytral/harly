import "server-only";

import { and, desc, eq } from "drizzle-orm";

import { activityEvents, db, offerApprovals, offers } from "@harly/db";

import { getTranslations } from "@/i18n/server";
import { hasActorPermission } from "@/features/workspaces/permissions-server";
import { logAuditEvent } from "@/lib/audit-log";
import { notify } from "@/features/comms/notify";
import { announce } from "@/server/events/product-events";
import {
  hasPendingApproval,
  listOfferApproverIds,
  workspaceRequiresOfferApproval,
} from "./approval-policy";
import {
  nextApprovalTransition,
  type ApprovalRefusal,
} from "./approval-state";
import { hashOfferTerms, offerHasExpired } from "./core";
import { getOfferRecord } from "./lifecycle";

export class OfferApprovalError extends Error {
  constructor(
    readonly code: ApprovalRefusal | "offerNotFound" | "expired" | "offerChanged" | "notApprover",
  ) {
    super(code);
  }
}

async function notifyApprovalEvent(input: {
  workspaceId: string;
  actorUserId: string;
  recipientIds: string[];
  offer: { id: string; title: string; candidateId: string };
  key: "offerApprovalRequested" | "offerApprovalApproved" | "offerApprovalRejected";
  comment?: string | null;
  dedupeKey: string;
}) {
  const t = await getTranslations("server.offers.actions");
  await notify(
    {
      workspaceId: input.workspaceId,
      // The recipients are already without the actor where they should be.
      actorUserId: null,
      actorId: input.actorUserId,
      surface: "dashboard",
      event: { kind: "team", type: "approval", candidateId: input.offer.candidateId, recipients: input.recipientIds.filter((id) => id !== input.actorUserId) },
      notificationType: `offer.${input.key === "offerApprovalRequested" ? "approval_requested" : input.key === "offerApprovalApproved" ? "approval_approved" : "approval_rejected"}`,
      title: t(`approvalNotice.${input.key}`, { title: input.offer.title }),
      body: input.comment ?? undefined,
      href: `/dashboard/candidates/${input.offer.candidateId}`,
      metadata: { offerId: input.offer.id },
      copy: {
      key: input.key,
      values: { offerTitle: input.offer.title, comment: input.comment ?? "" },
    },
      dedupeKey: input.dedupeKey,
    },
  );
}

/** Ask the approvers to review a draft's current terms (the offer stays a draft). */
export async function requestOfferApproval(input: {
  workspaceId: string;
  actorUserId: string;
  offerId: string;
  note?: string | null;
}) {
  const { workspaceId, actorUserId } = input;
  const offer = await getOfferRecord(workspaceId, input.offerId);
  if (!offer) throw new OfferApprovalError("offerNotFound");
  if (offerHasExpired(offer.expiresAt)) throw new OfferApprovalError("expired");

  const required = await workspaceRequiresOfferApproval(workspaceId);
  const step = nextApprovalTransition({
    action: "request",
    offerStatus: offer.status,
    approvalPending: await hasPendingApproval(workspaceId, offer.id),
    workspaceRequiresApproval: required,
  });
  if (!step.ok) throw new OfferApprovalError(step.refusal);

  const approval = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ status: offers.status })
      .from(offers)
      .where(and(eq(offers.workspaceId, workspaceId), eq(offers.id, offer.id)))
      .for("update")
      .limit(1);
    if (!locked || locked.status !== "draft") throw new OfferApprovalError("offerChanged");
    if (await hasPendingApproval(workspaceId, offer.id, tx)) {
      throw new OfferApprovalError("alreadyPending");
    }

    const [created] = await tx
      .insert(offerApprovals)
      .values({
        workspaceId,
        offerId: offer.id,
        status: "pending",
        requestedById: actorUserId,
        requestNote: input.note?.trim() || null,
        termsHash: hashOfferTerms(offer),
      })
      .returning();
    await tx
      .update(offers)
      // Touch the row so an editor that loaded it before the request cannot
      // overwrite the terms that were put up for approval.
      .set({ updatedAt: new Date() })
      .where(and(eq(offers.workspaceId, workspaceId), eq(offers.id, offer.id)));
    await tx.insert(activityEvents).values({
      workspaceId,
      actorId: actorUserId,
      entityType: "application",
      entityId: offer.applicationId,
      type: "offer.approval_requested",
      metadata: { title: offer.title },
    });
    return created;
  });

  const approvers = await listOfferApproverIds(workspaceId);
  await notifyApprovalEvent({
    workspaceId,
    actorUserId,
    recipientIds: approvers,
    offer,
    key: "offerApprovalRequested",
    comment: input.note,
    dedupeKey: `offer-approval:${approval.id}:requested`,
  });
  await logAuditEvent({
    workspaceId,
    actorId: actorUserId,
    action: "offer.approval_requested",
    resourceType: "offer",
    resourceId: offer.id,
    severity: "info",
    metadata: { approvalId: approval.id },
  });
  return approval;
}

/**
 * Approve or reject the pending request. The caller must hold `offers:approve`
 * (checked here for every transport) and cannot be the requester.
 */
export async function decideOfferApproval(input: {
  workspaceId: string;
  actorUserId: string;
  offerId: string;
  decision: "approve" | "reject";
  comment?: string | null;
}) {
  const { workspaceId, actorUserId } = input;
  if (!(await hasActorPermission(workspaceId, actorUserId, "offers:approve"))) {
    throw new OfferApprovalError("notApprover");
  }
  const offer = await getOfferRecord(workspaceId, input.offerId);
  if (!offer) throw new OfferApprovalError("offerNotFound");

  const [pending] = await db
    .select()
    .from(offerApprovals)
    .where(
      and(
        eq(offerApprovals.workspaceId, workspaceId),
        eq(offerApprovals.offerId, offer.id),
        eq(offerApprovals.status, "pending"),
      ),
    )
    .limit(1);
  const step = nextApprovalTransition({
    action: input.decision,
    offerStatus: offer.status,
    approvalPending: Boolean(pending),
    workspaceRequiresApproval: true,
    actorIsRequester: pending?.requestedById === actorUserId,
    comment: input.comment,
  });
  if (!step.ok) throw new OfferApprovalError(step.refusal);
  if (!pending) throw new OfferApprovalError("notPending");

  const now = new Date();
  await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ status: offers.status })
      .from(offers)
      .where(and(eq(offers.workspaceId, workspaceId), eq(offers.id, offer.id)))
      .for("update")
      .limit(1);
    if (!locked || locked.status !== "draft") {
      throw new OfferApprovalError("offerChanged");
    }
    const [decided] = await tx
      .update(offerApprovals)
      .set({
        status: step.approvalStatus,
        decidedById: actorUserId,
        decisionComment: input.comment?.trim() || null,
        decidedAt: now,
        updatedAt: now,
      })
      .where(
        and(eq(offerApprovals.id, pending.id), eq(offerApprovals.status, "pending")),
      )
      .returning({ id: offerApprovals.id });
    if (!decided) throw new OfferApprovalError("offerChanged");
    await tx
      .update(offers)
      .set({
        updatedAt: now,
        ...(input.decision === "approve"
          ? {
              approvedAt: now,
              approvedById: actorUserId,
              // What was approved is what was put up for approval.
              approvedTermsHash: pending.termsHash,
            }
          : {}),
      })
      .where(and(eq(offers.workspaceId, workspaceId), eq(offers.id, offer.id)));
    await tx.insert(activityEvents).values({
      workspaceId,
      actorId: actorUserId,
      entityType: "application",
      entityId: offer.applicationId,
      type: `offer.approval_${step.approvalStatus}`,
      metadata: { title: offer.title, comment: input.comment ?? null },
    });
  });
  await announce({
    name: "offer.approval_decided",
    workspaceId,
    actorId: actorUserId,
    aggregateType: "offer",
    aggregateId: offer.id,
    payload: { offer: { id: offer.id }, decision: step.approvalStatus },
  });

  await notifyApprovalEvent({
    workspaceId,
    actorUserId,
    recipientIds: pending.requestedById ? [pending.requestedById] : [],
    offer,
    key: input.decision === "approve" ? "offerApprovalApproved" : "offerApprovalRejected",
    comment: input.comment,
    dedupeKey: `offer-approval:${pending.id}:${step.approvalStatus}`,
  });
  await logAuditEvent({
    workspaceId,
    actorId: actorUserId,
    action: `offer.approval_${step.approvalStatus}`,
    resourceType: "offer",
    resourceId: offer.id,
    severity: input.decision === "reject" ? "warning" : "info",
    metadata: { approvalId: pending.id, comment: input.comment ?? null },
  });
}

/** Take a pending request back so the draft can be edited again. */
export async function cancelOfferApproval(input: {
  workspaceId: string;
  actorUserId: string;
  offerId: string;
}) {
  const { workspaceId, actorUserId } = input;
  const offer = await getOfferRecord(workspaceId, input.offerId);
  if (!offer) throw new OfferApprovalError("offerNotFound");
  const step = nextApprovalTransition({
    action: "cancel",
    offerStatus: offer.status,
    approvalPending: await hasPendingApproval(workspaceId, offer.id),
    workspaceRequiresApproval: true,
  });
  if (!step.ok) throw new OfferApprovalError(step.refusal);

  await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ status: offers.status })
      .from(offers)
      .where(and(eq(offers.workspaceId, workspaceId), eq(offers.id, offer.id)))
      .for("update")
      .limit(1);
    if (!locked || locked.status !== "draft") {
      throw new OfferApprovalError("offerChanged");
    }
    await tx
      .update(offerApprovals)
      .set({ status: "cancelled", decidedById: actorUserId, decidedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(offerApprovals.workspaceId, workspaceId),
          eq(offerApprovals.offerId, offer.id),
          eq(offerApprovals.status, "pending"),
        ),
      );
    await tx
      .update(offers)
      .set({ updatedAt: new Date() })
      .where(and(eq(offers.workspaceId, workspaceId), eq(offers.id, offer.id)));
    await tx.insert(activityEvents).values({
      workspaceId,
      actorId: actorUserId,
      entityType: "application",
      entityId: offer.applicationId,
      type: "offer.approval_cancelled",
      metadata: { title: offer.title },
    });
  });
}

/** The approval rounds of an offer, newest first. */
export async function listOfferApprovals(workspaceId: string, offerId: string) {
  return db
    .select()
    .from(offerApprovals)
    .where(
      and(eq(offerApprovals.workspaceId, workspaceId), eq(offerApprovals.offerId, offerId)),
    )
    .orderBy(desc(offerApprovals.createdAt));
}
