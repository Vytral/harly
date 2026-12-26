import "server-only";

import { and, desc, eq, inArray, isNull, ne } from "drizzle-orm";

import {
  applications,
  candidates,
  db,
  documentRequests,
  documents,
  jobs,
  user as authUsers,
} from "@harly/db";

import { getWorkspaceContext } from "@/features/workspaces/context";
import { can } from "@/features/workspaces/permissions-server";
import { findCandidateSigners } from "./candidate-signer";
import type { DocumentRequestItem, PortalDocumentRequestItem } from "./requests-shared";

const requestedByUser = authUsers;

function mapRow(row: {
  id: string;
  applicationId: string;
  candidateId: string;
  packageId: string | null;
  title: string;
  instructions: string | null;
  status: string;
  dueAt: Date | null;
  documentId: string | null;
  documentName: string | null;
  signatureStatus: string | null;
  signatureProvider: string | null;
  requestedByName: string | null;
  submittedAt: Date | null;
  reviewedByName: string | null;
  reviewedAt: Date | null;
  reviewNote: string | null;
  createdAt: Date;
}): DocumentRequestItem {
  return {
    id: row.id,
    applicationId: row.applicationId,
    candidateId: row.candidateId,
    packageId: row.packageId,
    title: row.title,
    instructions: row.instructions,
    status: row.status as DocumentRequestItem["status"],
    dueAt: row.dueAt?.toISOString() ?? null,
    documentId: row.documentId,
    documentName: row.documentName,
    signatureStatus: (row.signatureStatus as DocumentRequestItem["signatureStatus"]) ?? null,
    signatureProvider: row.signatureProvider,
    requestedByName: row.requestedByName,
    submittedAt: row.submittedAt?.toISOString() ?? null,
    reviewedByName: row.reviewedByName,
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
    reviewNote: row.reviewNote,
    createdAt: row.createdAt.toISOString(),
  };
}

const baseColumns = {
  id: documentRequests.id,
  applicationId: documentRequests.applicationId,
  candidateId: documentRequests.candidateId,
  packageId: documentRequests.packageId,
  title: documentRequests.title,
  instructions: documentRequests.instructions,
  status: documentRequests.status,
  dueAt: documentRequests.dueAt,
  documentId: documentRequests.documentId,
  documentName: documents.name,
  signatureStatus: documents.signatureStatus,
  signatureProvider: documents.signatureProvider,
  requestedByName: requestedByUser.name,
  submittedAt: documentRequests.submittedAt,
  reviewedByName: authUsers.name,
  reviewedAt: documentRequests.reviewedAt,
  reviewNote: documentRequests.reviewNote,
  createdAt: documentRequests.createdAt,
};

/** Recruiter-side: every document request for a candidate across applications. */
export async function listDocumentRequestsForCandidate(
  candidateId: string,
): Promise<DocumentRequestItem[]> {
  if (!(await can("documents:read"))) return [];
  const { organization } = await getWorkspaceContext();
  const rows = await db
    .select(baseColumns)
    .from(documentRequests)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, documentRequests.candidateId),
        eq(candidates.workspaceId, organization.id),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      applications,
      and(
        eq(applications.id, documentRequests.applicationId),
        eq(applications.workspaceId, organization.id),
      ),
    )
    .leftJoin(documents, eq(documents.id, documentRequests.documentId))
    .leftJoin(authUsers, eq(authUsers.id, documentRequests.requestedById))
    .where(
      and(
        eq(documentRequests.workspaceId, organization.id),
        eq(documentRequests.candidateId, candidateId),
      ),
    )
    .orderBy(desc(documentRequests.createdAt));
  return rows.map(mapRow);
}

/**
 * Portal-side: the requests of these applications, scoped to the candidate, with
 * whether each document is waiting for the candidate's own signature. No session
 * import here — the caller already resolved the portal session, so it passes the
 * trusted workspaceId + candidateId + applicationIds.
 */
export async function listDocumentRequestsForPortal(input: {
  workspaceId: string;
  candidateId: string;
  applicationIds: readonly string[];
}): Promise<PortalDocumentRequestItem[]> {
  if (input.applicationIds.length === 0) return [];
  const rows = await db
    .select(baseColumns)
    .from(documentRequests)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, documentRequests.candidateId),
        eq(candidates.workspaceId, input.workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      applications,
      and(
        eq(applications.id, documentRequests.applicationId),
        eq(applications.workspaceId, input.workspaceId),
      ),
    )
    .leftJoin(documents, eq(documents.id, documentRequests.documentId))
    .leftJoin(authUsers, eq(authUsers.id, documentRequests.requestedById))
    .where(
      and(
        eq(documentRequests.workspaceId, input.workspaceId),
        inArray(documentRequests.applicationId, [...input.applicationIds]),
        eq(documentRequests.candidateId, input.candidateId),
        // Cancelled requests are kept for the recruiters' history only.
        ne(documentRequests.status, "cancelled"),
      ),
    )
    .orderBy(desc(documentRequests.createdAt));
  const signers = await findCandidateSigners({
    workspaceId: input.workspaceId,
    candidateId: input.candidateId,
    documentIds: rows.flatMap((row) => (row.documentId && row.signatureStatus === "pending" ? [row.documentId] : [])),
  });
  const now = new Date();
  return rows.map((row) => {
    const linkExpiresAt = (row.documentId && signers.get(row.documentId)?.linkExpiresAt) || null;
    const awaiting = linkExpiresAt !== null && linkExpiresAt > now;
    return {
      ...mapRow(row),
      awaitingCandidateSignature: awaiting,
      signatureExpiresAt: awaiting ? linkExpiresAt.toISOString() : null,
    };
  });
}

/** Open applications a recruiter can attach a request to, for the request dialog. */
export async function listCandidateApplicationsForRequest(candidateId: string) {
  const { organization } = await getWorkspaceContext();
  return db
    .select({ id: applications.id, jobTitle: jobs.title, status: applications.status })
    .from(applications)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, applications.candidateId),
        eq(candidates.workspaceId, organization.id),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      jobs,
      and(
        eq(jobs.id, applications.jobId),
        eq(jobs.workspaceId, organization.id),
        isNull(jobs.deletedAt),
      ),
    )
    .where(
      and(
        eq(applications.workspaceId, organization.id),
        eq(applications.candidateId, candidateId),
      ),
    )
    .orderBy(desc(applications.createdAt));
}
