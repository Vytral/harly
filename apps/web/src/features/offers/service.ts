import "server-only";

import { and, desc, eq, exists, inArray, isNull, lt, or, sql } from "drizzle-orm";

import { ApiError, type Cursor } from "@harly/api";
import {
  activityEvents,
  applications,
  candidates,
  db,
  jobs,
  offerApprovals,
  offers,
  workflowDocumentTemplates,
  type Offer,
} from "@harly/db";

import {
  cancelOfferApproval,
  decideOfferApproval,
  OfferApprovalError,
  requestOfferApproval,
} from "./approval";
import {
  assertOfferTerms,
  getWorkspaceTimeZone,
  hashOfferTerms,
  normalizeCurrencyCode,
  type OfferTerms,
} from "./core";
import { extendOfferDeadline, OfferDeadlineError } from "./deadlines";
import { OfferDecisionError } from "./decision";
import {
  decideOfferNow,
  getOfferRecord,
  hasSendInFlight,
  OfferLifecycleError,
  sendOfferNow,
  withdrawOfferNow,
  type OfferRecord,
} from "./lifecycle";
import { hasPendingApproval } from "./approval-policy";
import { deriveApproval, type DerivedApproval } from "./approval-state";
import { OPEN_OFFER_STATUSES, type OfferDeclineReasonCode } from "./shared";
import { discardOfferLetter } from "@/lib/esign/offer-cycle";
import { jobInScopeSql, type ActorAccess } from "@/features/workspaces/actor-access";

/** Workspace-scoped offer service for REST API. Never reads session state. */

export type OfferApiInput = {
  title: string;
  salaryAmount: number | null;
  currency: string | null;
  salaryPeriod: "annual" | "monthly" | null;
  equity: string | null;
  startDate: Date | null;
  expiresAt: Date | null;
  notes: string | null;
  /** Workspace document template the letter is rendered from. */
  letterTemplateId?: string | null;
  /** The closed offer this one replaces when an offer is re-issued. */
  supersedesOfferId?: string | null;
};

export function serializeOffer(offer: Offer) {
  return {
    id: offer.id,
    applicationId: offer.applicationId,
    candidateId: offer.candidateId,
    jobId: offer.jobId,
    status: offer.status,
    title: offer.title,
    salaryAmount: offer.salaryAmount,
    currency: offer.currency,
    salaryPeriod: offer.salaryPeriod,
    equity: offer.equity,
    startDate: offer.startDate?.toISOString() ?? null,
    expiresAt: offer.expiresAt?.toISOString() ?? null,
    notes: offer.notes,
    createdById: offer.createdById,
    sentAt: offer.sentAt?.toISOString() ?? null,
    decidedAt: offer.decidedAt?.toISOString() ?? null,
    declineReasonCode: offer.declineReasonCode,
    declineReason: offer.declineReason,
    supersedesOfferId: offer.supersedesOfferId,
    letterTemplateId: offer.letterTemplateId,
    approvedAt: offer.approvedAt?.toISOString() ?? null,
    createdAt: offer.createdAt.toISOString(),
    updatedAt: offer.updatedAt.toISOString(),
  };
}

/** Approval state derived for each offer from its latest approval round. */
async function loadApprovalStates(rows: readonly Offer[]) {
  const states = new Map<string, DerivedApproval>();
  if (rows.length === 0) return states;
  const rounds = await db
    .select({ offerId: offerApprovals.offerId, status: offerApprovals.status })
    .from(offerApprovals)
    .where(inArray(offerApprovals.offerId, rows.map((row) => row.id)))
    .orderBy(desc(offerApprovals.createdAt));
  const latest = new Map<string, "pending" | "approved" | "rejected" | "cancelled">();
  for (const round of rounds) {
    if (!latest.has(round.offerId)) latest.set(round.offerId, round.status as "pending" | "approved" | "rejected" | "cancelled");
  }
  for (const row of rows) {
    states.set(
      row.id,
      deriveApproval({
        latestRoundStatus: latest.get(row.id) ?? null,
        approvedTermsHash: row.approvedTermsHash,
        termsHash: hashOfferTerms(row),
      }),
    );
  }
  return states;
}

/** `serializeOffer` plus the derived `approvalStatus` and `termsApproved`. */
export async function serializeOfferWithApproval(offer: Offer) {
  const states = await loadApprovalStates([offer]);
  return { ...serializeOffer(offer), ...states.get(offer.id)! };
}

/** The derived approval state of one offer (for the MCP). */
export async function getOfferApprovalState(workspaceId: string, offerId: string) {
  const offer = await getOfferForApi({ workspaceId, offerId });
  return (await loadApprovalStates([offer])).get(offer.id)!;
}

export async function serializeOffersWithApproval(rows: readonly Offer[]) {
  const states = await loadApprovalStates(rows);
  return rows.map((row) => ({ ...serializeOffer(row), ...states.get(row.id)! }));
}

function cursorWhere(cursor: Cursor | null) {
  if (!cursor) return undefined;
  const createdAt = new Date(cursor.createdAt);
  return or(
    lt(offers.createdAt, createdAt),
    and(eq(offers.createdAt, createdAt), lt(offers.id, cursor.id)),
  );
}

async function assertOfferTermsOrThrow(workspaceId: string, values: OfferTerms) {
  const result = assertOfferTerms(values, {
    timeZone: await getWorkspaceTimeZone(workspaceId),
  });
  if (!result.ok) throw ApiError.unprocessable(result.message);
}

/** Map a lifecycle refusal to the API error with the same meaning. */
function lifecycleApiError(error: OfferLifecycleError): ApiError {
  switch (error.code) {
    case "offerNotFound":
      return ApiError.notFound("Offer not found.");
    case "candidateNoEmail":
      return ApiError.unprocessable("The candidate does not have an email address.");
    case "deliveryFailed":
      return ApiError.internal(error.detail ?? "The offer email could not be delivered.");
    case "notDraft":
      return ApiError.conflict("Only draft offers can be sent.");
    case "notSent":
      return ApiError.conflict("Only sent offers can be decided.");
    case "expired":
      return ApiError.conflict("This offer has expired and can no longer be sent.");
    case "applicationNotActive":
    case "applicationNotFound":
      return ApiError.conflict("Only active applications can receive an offer.");
    case "signingSetupFailed":
      return ApiError.conflict(
        "Could not create the signature request. Check the DocuSeal connection and try again.",
      );
    case "letterFailed":
      return ApiError.conflict("Could not prepare the offer letter for signing.");
    case "signatureFieldRequired":
      return ApiError.conflict(
        "Place at least one required signature field before sending the offer.",
      );
    case "approvalRequired":
      return ApiError.conflict(
        "This workspace requires approval for the current terms before an offer can be sent.",
      );
    case "approvalPending":
      return ApiError.conflict("This offer is waiting for approval.");
    case "cannotWithdraw":
      return ApiError.conflict("This offer can no longer be withdrawn.");
    case "offerChanged":
      return ApiError.conflict("Offer changed. Refresh and try again.");
  }
}

function approvalApiError(error: OfferApprovalError): ApiError {
  switch (error.code) {
    case "offerNotFound":
      return ApiError.notFound("Offer not found.");
    case "notApprover":
      return ApiError.forbidden("Approving offers needs the offers:approve permission.");
    case "selfApproval":
      return ApiError.conflict("You cannot approve or reject your own approval request.");
    case "commentRequired":
      return ApiError.unprocessable("A comment is required to reject an offer.");
    case "notRequired":
      return ApiError.conflict("This workspace does not require offer approval.");
    case "expired":
      return ApiError.conflict("This offer's respond-by date has passed.");
    case "notDraft":
      return ApiError.conflict("Only draft offers can be sent for approval.");
    case "notPending":
      return ApiError.conflict("This offer has no pending approval request.");
    default:
      return ApiError.conflict("Offer changed. Refresh and try again.");
  }
}

export async function listOffersForApi(input: {
  workspaceId: string;
  /** The member the key acts as; records outside their role scope are left out. */
  viewer: ActorAccess;
  candidateId?: string;
  applicationId?: string;
  status?: Offer["status"];
  cursor: Cursor | null;
  limit: number;
}): Promise<Offer[]> {
  return db
    .select()
    .from(offers)
    .where(
      and(
        eq(offers.workspaceId, input.workspaceId),
        jobInScopeSql(input.viewer, offers.jobId),
        exists(
          db
            .select({ id: candidates.id })
            .from(candidates)
            .where(
              and(
                eq(candidates.id, offers.candidateId),
                eq(candidates.workspaceId, input.workspaceId),
                isNull(candidates.deletedAt),
              ),
            ),
        ),
        exists(
          db
            .select({ id: applications.id })
            .from(applications)
            .where(
              and(
                eq(applications.id, offers.applicationId),
                eq(applications.workspaceId, input.workspaceId),
                eq(applications.candidateId, offers.candidateId),
                eq(applications.jobId, offers.jobId),
              ),
            ),
        ),
        exists(
          db
            .select({ id: jobs.id })
            .from(jobs)
            .where(
              and(
                eq(jobs.id, offers.jobId),
                eq(jobs.workspaceId, input.workspaceId),
                isNull(jobs.deletedAt),
              ),
            ),
        ),
        input.candidateId
          ? eq(offers.candidateId, input.candidateId)
          : undefined,
        input.applicationId
          ? eq(offers.applicationId, input.applicationId)
          : undefined,
        input.status ? eq(offers.status, input.status) : undefined,
        cursorWhere(input.cursor),
      ),
    )
    .orderBy(desc(offers.createdAt), desc(offers.id))
    .limit(input.limit + 1);
}

export async function getOfferForApi(input: {
  workspaceId: string;
  offerId: string;
  database?: typeof db;
}): Promise<OfferRecord> {
  const offer = await getOfferRecord(input.workspaceId, input.offerId, input.database ?? db);
  if (!offer) throw ApiError.notFound("Offer not found.");
  return offer;
}

async function assertLetterTemplate(workspaceId: string, templateId: string | null | undefined) {
  if (!templateId) return;
  const [row] = await db
    .select({ id: workflowDocumentTemplates.id })
    .from(workflowDocumentTemplates)
    .where(
      and(
        eq(workflowDocumentTemplates.workspaceId, workspaceId),
        eq(workflowDocumentTemplates.id, templateId),
        isNull(workflowDocumentTemplates.archivedAt),
      ),
    )
    .limit(1);
  if (!row) throw ApiError.unprocessable("letterTemplateId is not an active document template.");
}

export async function createOfferForApi(input: {
  workspaceId: string;
  actorUserId: string;
  applicationId: string;
  values: OfferApiInput;
  workflowEffectId?: string;
  database?: typeof db;
}): Promise<Offer> {
  const currency = normalizeCurrencyCode(input.values.currency);
  const values = { ...input.values, currency };
  await assertOfferTermsOrThrow(input.workspaceId, values);
  await assertLetterTemplate(input.workspaceId, values.letterTemplateId);
  const database = input.database ?? db;

  const created = await database.transaction(async (tx) => {
    if (input.workflowEffectId) {
      const [existing] = await tx
        .select()
        .from(offers)
        .where(and(
          eq(offers.workspaceId, input.workspaceId),
          eq(offers.workflowEffectId, input.workflowEffectId),
        ))
        .limit(1);
      if (existing) return existing;
    }
    const [application] = await tx
      .select({
        id: applications.id,
        candidateId: applications.candidateId,
        jobId: applications.jobId,
        status: applications.status,
      })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, input.workspaceId),
          eq(applications.id, input.applicationId),
          exists(
            database
              .select({ id: candidates.id })
              .from(candidates)
              .where(
                and(
                  eq(candidates.id, applications.candidateId),
                  eq(candidates.workspaceId, input.workspaceId),
                  isNull(candidates.deletedAt),
                ),
              ),
          ),
          exists(
            database
              .select({ id: jobs.id })
              .from(jobs)
              .where(
                and(
                  eq(jobs.id, applications.jobId),
                  eq(jobs.workspaceId, input.workspaceId),
                  isNull(jobs.deletedAt),
                ),
              ),
          ),
        ),
      )
      .for("update")
      .limit(1);
    if (!application) throw ApiError.notFound("Application not found.");
    if (application.status !== "active") {
      throw ApiError.conflict("Only active applications can receive an offer.");
    }

    const [existingActiveOffer] = await tx
      .select({ id: offers.id, status: offers.status })
      .from(offers)
      .where(
        and(
          eq(offers.workspaceId, input.workspaceId),
          eq(offers.applicationId, application.id),
          inArray(offers.status, [...OPEN_OFFER_STATUSES]),
        ),
      )
      .limit(1);

    if (existingActiveOffer) {
      throw ApiError.conflict(
        `An active offer (${existingActiveOffer.status}) already exists for this application.`,
      );
    }

    if (values.supersedesOfferId) {
      const [previous] = await tx
        .select({ id: offers.id })
        .from(offers)
        .where(
          and(
            eq(offers.workspaceId, input.workspaceId),
            eq(offers.id, values.supersedesOfferId),
            eq(offers.applicationId, application.id),
            inArray(offers.status, ["declined", "expired", "withdrawn"]),
          ),
        )
        .limit(1);
      if (!previous) {
        throw ApiError.unprocessable(
          "supersedesOfferId must be a declined, expired or withdrawn offer of the same application.",
        );
      }
    }

    const [offer] = await tx
      .insert(offers)
      .values({
        workspaceId: input.workspaceId,
        applicationId: application.id,
        candidateId: application.candidateId,
        jobId: application.jobId,
        status: "draft",
        ...values,
        createdById: input.actorUserId,
        workflowEffectId: input.workflowEffectId ?? null,
      })
      .returning();

    await tx.insert(activityEvents).values({
      workspaceId: input.workspaceId,
      actorId: input.actorUserId,
      entityType: "application",
      entityId: application.id,
      type: "offer.created",
      metadata: { title: offer.title },
    });
    return offer;
  });

  return created;
}

export async function updateOfferForApi(input: {
  workspaceId: string;
  offerId: string;
  values: Partial<OfferApiInput>;
}): Promise<Offer> {
  const existing = await getOfferForApi(input);
  if (await hasPendingApproval(input.workspaceId, existing.id)) {
    throw ApiError.conflict(
      "This offer is waiting for approval. Cancel the approval request before editing it.",
    );
  }
  if (existing.status !== "draft") {
    throw ApiError.conflict("Only draft offers can be edited.");
  }
  if (await hasSendInFlight(input.workspaceId, existing.id)) {
    throw ApiError.conflict("This offer is being sent. Wait for delivery before editing its terms.");
  }

  const merged = { ...existing, ...input.values };
  const values = { ...merged, currency: normalizeCurrencyCode(merged.currency) };
  await assertOfferTermsOrThrow(input.workspaceId, values);
  await assertLetterTemplate(input.workspaceId, values.letterTemplateId);
  const [updated] = await db
    .update(offers)
    .set({
      title: values.title,
      salaryAmount: values.salaryAmount,
      currency: values.currency,
      salaryPeriod: values.salaryPeriod,
      equity: values.equity,
      startDate: values.startDate,
      expiresAt: values.expiresAt,
      notes: values.notes,
      letterTemplateId: values.letterTemplateId,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(offers.workspaceId, input.workspaceId),
        eq(offers.id, input.offerId),
        eq(offers.status, "draft"),
        sql`${offers.updatedAt} = ${existing.updatedAtVersion}::timestamptz`,
      ),
    )
    .returning();
  if (!updated) throw ApiError.conflict("Offer changed while you were editing it. Refresh and try again.");

  // A letter or signature request built from the old terms must not outlive
  // the edit: the next send regenerates it.
  if (existing.letterTermsHash && existing.letterTermsHash !== hashOfferTerms(updated)) {
    await discardOfferLetter({
      workspaceId: input.workspaceId,
      offerId: existing.id,
      reason: "terms_changed",
    });
  }
  return updated;
}

/** draft -> sent through the same service as the dashboard. */
export async function sendOfferForApi(input: {
  workspaceId: string;
  actorUserId: string;
  offerId: string;
  workflowEffectId?: string;
  database?: typeof db;
}): Promise<Offer> {
  try {
    const sent = await sendOfferNow(input);
    return sent.offer;
  } catch (error) {
    if (error instanceof OfferLifecycleError) throw lifecycleApiError(error);
    throw error;
  }
}

/** sent -> accepted | declined, with the same rules as the dashboard. */
export async function decideOfferForApi(input: {
  workspaceId: string;
  actorUserId: string;
  offerId: string;
  decision: "accepted" | "declined";
  declineReasonCode?: OfferDeclineReasonCode | null;
  declineReason?: string | null;
}): Promise<Offer> {
  try {
    const decided = await decideOfferNow({ ...input, source: "api" });
    return decided.offer;
  } catch (error) {
    if (error instanceof OfferLifecycleError) throw lifecycleApiError(error);
    if (error instanceof OfferDecisionError) {
      switch (error.code) {
        case "offerChanged":
          throw ApiError.conflict("Only sent offers can be decided.");
        case "offerExpired":
          throw ApiError.conflict("This offer has expired and can no longer be accepted.");
        case "applicationNotFound":
          throw ApiError.notFound("Application not found.");
        default:
          throw ApiError.conflict("This application is no longer active. Refresh and try again.");
      }
    }
    throw error;
  }
}

/** draft | sent -> withdrawn. */
export async function withdrawOfferForApi(input: {
  workspaceId: string;
  actorUserId: string;
  offerId: string;
}): Promise<Offer> {
  try {
    return (await withdrawOfferNow(input)).offer;
  } catch (error) {
    if (error instanceof OfferLifecycleError) throw lifecycleApiError(error);
    throw error;
  }
}

/** Ask for approval of a draft. */
export async function requestOfferApprovalForApi(input: {
  workspaceId: string;
  actorUserId: string;
  offerId: string;
  note?: string | null;
}): Promise<Offer> {
  try {
    await requestOfferApproval(input);
  } catch (error) {
    if (error instanceof OfferApprovalError) throw approvalApiError(error);
    throw error;
  }
  return getOfferForApi(input);
}

/** Approve or reject the pending request (the actor needs `offers:approve`). */
export async function decideOfferApprovalForApi(input: {
  workspaceId: string;
  actorUserId: string;
  offerId: string;
  decision: "approve" | "reject";
  comment?: string | null;
}): Promise<Offer> {
  try {
    await decideOfferApproval(input);
  } catch (error) {
    if (error instanceof OfferApprovalError) throw approvalApiError(error);
    throw error;
  }
  return getOfferForApi(input);
}

/** Take a pending approval request back. */
export async function cancelOfferApprovalForApi(input: {
  workspaceId: string;
  actorUserId: string;
  offerId: string;
}): Promise<Offer> {
  try {
    await cancelOfferApproval(input);
  } catch (error) {
    if (error instanceof OfferApprovalError) throw approvalApiError(error);
    throw error;
  }
  return getOfferForApi(input);
}

/** Move the respond-by date of a sent or just-expired offer. */
export async function extendOfferDeadlineForApi(input: {
  workspaceId: string;
  actorUserId: string;
  offerId: string;
  expiresAt: Date;
}): Promise<Offer> {
  try {
    return await extendOfferDeadline(input);
  } catch (error) {
    if (error instanceof OfferLifecycleError) throw lifecycleApiError(error);
    if (error instanceof OfferDeadlineError) throw ApiError.unprocessable(error.message);
    throw error;
  }
}
