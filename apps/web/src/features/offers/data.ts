import "server-only";

import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import {
  candidates,
  db,
  jobs,
  offerApprovals,
  offers,
  user as authUsers,
} from "@harly/db";

import { listOfferRequestsByOffer } from "@/features/candidate-requests/staff";
import { actorHasPermission, jobScopeSql } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { can } from "@/features/workspaces/permissions-server";
import { workspaceRequiresOfferApproval } from "./approval-policy";
import { deriveApproval } from "./approval-state";
import { hashOfferTerms } from "./core";
import type {
  CandidateOfferItem,
  OfferApprovalItem,
  OfferApprovalStatus,
  OfferDeclineReasonCode,
  OfferStatus,
} from "./shared";

/**
 * All offers across a candidate's applications, newest first. Needs one of
 * `offers:manage`, `offers:decide` or `offers:approve`: offer terms are
 * compensation data, so the check lives here and not only in the callers.
 */
export async function listOffersForCandidate(
  candidateId: string,
): Promise<CandidateOfferItem[]> {
  const { organization: workspace, user } = await getWorkspaceContext();
  const [canManage, canDecide, canApprove] = await Promise.all([
    can("offers:manage"),
    can("offers:decide"),
    can("offers:approve"),
  ]);
  if (!canManage && !canDecide && !canApprove) {
    throw new Error("You don't have permission to view offers.");
  }
  const actor = await resolveSearchActor();
  const requiresApproval = await workspaceRequiresOfferApproval(workspace.id);

  const rows = await db
    .select({
      id: offers.id,
      applicationId: offers.applicationId,
      jobTitle: jobs.title,
      status: offers.status,
      title: offers.title,
      salaryAmount: offers.salaryAmount,
      currency: offers.currency,
      salaryPeriod: offers.salaryPeriod,
      equity: offers.equity,
      startDate: offers.startDate,
      expiresAt: offers.expiresAt,
      notes: offers.notes,
      createdByName: authUsers.name,
      createdByImage: authUsers.image,
      decidedAt: offers.decidedAt,
      createdAt: offers.createdAt,
      sentAt: offers.sentAt,
      declineReasonCode: offers.declineReasonCode,
      declineReason: offers.declineReason,
      supersedesOfferId: offers.supersedesOfferId,
      approvedTermsHash: offers.approvedTermsHash,
      letterTemplateId: offers.letterTemplateId,
    })
    .from(offers)
    .innerJoin(
      candidates,
      and(
        eq(candidates.workspaceId, workspace.id),
        eq(candidates.id, offers.candidateId),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      jobs,
      and(
        eq(jobs.workspaceId, workspace.id),
        eq(jobs.id, offers.jobId),
        isNull(jobs.deletedAt),
        // An offer is visible only when its job is inside the caller's scope.
        // Scoping here, not in the page or AI tool, keeps every reader consistent.
        jobScopeSql(actor),
      ),
    )
    .leftJoin(authUsers, eq(authUsers.id, offers.createdById))
    .where(
      and(
        eq(offers.workspaceId, workspace.id),
        eq(offers.candidateId, candidateId),
        isNull(jobs.deletedAt),
      ),
    )
    .orderBy(desc(offers.createdAt));

  const approvals = rows.length
    ? await loadApprovals(workspace.id, rows.map((row) => row.id))
    : new Map<string, ApprovalRow[]>();
  const requests = canManage && actorHasPermission(actor, "offers:manage")
    ? await listOfferRequestsByOffer(actor, rows.map((row) => row.id))
    : null;

  return rows.map(({ approvedTermsHash, ...row }) => {
    const hash = hashOfferTerms({
      title: row.title,
      salaryAmount: row.salaryAmount,
      currency: row.currency,
      salaryPeriod: row.salaryPeriod,
      equity: row.equity,
      startDate: row.startDate,
      expiresAt: row.expiresAt,
      notes: row.notes,
      letterTemplateId: row.letterTemplateId,
    });
    const rounds = approvals.get(row.id) ?? [];
    const derived = deriveApproval({
      latestRoundStatus: rounds[0]?.status ?? null,
      approvedTermsHash,
      termsHash: hash,
    });
    return {
      ...row,
      status: row.status as OfferStatus,
      requests: requests?.get(row.id) ?? [],
      declineReasonCode: row.declineReasonCode as OfferDeclineReasonCode | null,
      startDate: row.startDate?.toISOString() ?? null,
      expiresAt: row.expiresAt?.toISOString() ?? null,
      decidedAt: row.decidedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      sentAt: row.sentAt?.toISOString() ?? null,
      requiresApproval,
      approvalStatus: derived.approvalStatus,
      readyToSend: !requiresApproval || derived.termsApproved,
      viewerCanApprove:
        canApprove &&
        row.status === "draft" &&
        derived.approvalStatus === "pending" &&
        rounds[0]?.requestedById !== user.id,
      approvals: rounds.map((round) => ({
        id: round.id,
        status: round.status,
        requestedByName: round.requestedByName,
        requestedByImage: round.requestedByImage,
        requestNote: round.requestNote,
        decidedByName: round.decidedByName,
        decidedByImage: round.decidedByImage,
        decisionComment: round.decisionComment,
        decidedAt: round.decidedAt,
        createdAt: round.createdAt,
      })),
    };
  });
}

/**
 * The status of each offer on a candidate's applications, without terms: what
 * the step gates need (an offer in progress, an accepted offer) for a viewer
 * who may see the candidate but not offer terms. Scoped like the full list.
 */
export async function listOfferStatusesForCandidate(
  candidateId: string,
): Promise<Array<{ id: string; applicationId: string; status: OfferStatus }>> {
  const { organization: workspace } = await getWorkspaceContext();
  const actor = await resolveSearchActor();
  const rows = await db
    .select({ id: offers.id, applicationId: offers.applicationId, status: offers.status })
    .from(offers)
    .innerJoin(
      jobs,
      and(
        eq(jobs.workspaceId, workspace.id),
        eq(jobs.id, offers.jobId),
        isNull(jobs.deletedAt),
        jobScopeSql(actor),
      ),
    )
    .where(and(eq(offers.workspaceId, workspace.id), eq(offers.candidateId, candidateId)));
  return rows.map((row) => ({ ...row, status: row.status as OfferStatus }));
}

export type ApprovalRow = OfferApprovalItem & { requestedById: string | null };

/** Approval rounds of the given offers, newest first per offer. */
export async function loadApprovals(
  workspaceId: string,
  offerIds: string[],
): Promise<Map<string, ApprovalRow[]>> {
  const decider = alias(authUsers, "offer_approval_decider");
  const rows = await db
    .select({
      offerId: offerApprovals.offerId,
      id: offerApprovals.id,
      status: offerApprovals.status,
      requestedById: offerApprovals.requestedById,
      requestedByName: authUsers.name,
      requestedByImage: authUsers.image,
      requestNote: offerApprovals.requestNote,
      decidedByName: decider.name,
      decidedByImage: decider.image,
      decisionComment: offerApprovals.decisionComment,
      decidedAt: offerApprovals.decidedAt,
      createdAt: offerApprovals.createdAt,
    })
    .from(offerApprovals)
    .leftJoin(authUsers, eq(authUsers.id, offerApprovals.requestedById))
    .leftJoin(decider, eq(decider.id, offerApprovals.decidedById))
    .where(
      and(
        eq(offerApprovals.workspaceId, workspaceId),
        inArray(offerApprovals.offerId, offerIds),
      ),
    )
    .orderBy(desc(offerApprovals.createdAt));
  const byOffer = new Map<string, ApprovalRow[]>();
  for (const { offerId, ...row } of rows) {
    const list = byOffer.get(offerId) ?? [];
    list.push({
      ...row,
      status: row.status as OfferApprovalStatus,
      decidedAt: row.decidedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    });
    byOffer.set(offerId, list);
  }
  return byOffer;
}
