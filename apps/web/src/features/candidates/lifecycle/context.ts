import "server-only";

import { and, eq, inArray, or, sql } from "drizzle-orm";

import {
  applications,
  candidateFiles,
  candidates,
  documentAssociations,
  documentRequests,
  documents,
} from "@harly/db";

import { addressesOnlyOf } from "../retention-copies";
import type { CandidateRef, Executor } from "./contract";

export async function applicationIdsOf(executor: Executor, ref: CandidateRef): Promise<string[]> {
  const rows = await executor
    .select({ id: applications.id })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, ref.workspaceId),
        eq(applications.candidateId, ref.candidateId),
      ),
    );
  return rows.map((row) => row.id);
}

/**
 * The candidate's own addresses, for what is keyed by address. Erasure and
 * export include the record's address even when another record shares it.
 */
export async function addressesWithOwn(executor: Executor, ref: CandidateRef): Promise<string[]> {
  const [own] = await executor
    .select({ email: candidates.email })
    .from(candidates)
    .where(and(eq(candidates.id, ref.candidateId), eq(candidates.workspaceId, ref.workspaceId)));
  const only = await addressesOnlyOf(executor, ref);
  return [...new Set([...(own ? [own.email.toLowerCase()] : []), ...only])];
}

/** Documents associated with the candidate or one of their applications. */
export async function associatedDocumentIds(
  executor: Executor,
  ref: CandidateRef,
  applicationIds: readonly string[],
): Promise<string[]> {
  const targets = (type: string, ids: readonly string[]) =>
    and(eq(documentAssociations.targetType, type), inArray(documentAssociations.targetId, [...ids]));
  const rows = await executor
    .select({ documentId: documentAssociations.documentId })
    .from(documentAssociations)
    .where(
      and(
        eq(documentAssociations.workspaceId, ref.workspaceId),
        or(
          targets("candidate", [ref.candidateId]),
          applicationIds.length > 0 ? targets("application", applicationIds) : undefined,
        ),
      ),
    );
  return [...new Set(rows.map((row) => row.documentId).filter((id): id is string => Boolean(id)))];
}

/**
 * Duplicates merged into the person, and those merged into them. Their records
 * moved, but stored copies made before the merge still carry their ids.
 */
export async function mergedIdsOf(executor: Executor, ref: CandidateRef): Promise<string[]> {
  const rows = (await executor.execute(sql`
    with recursive merged as (
      select "id" from "candidates"
      where "workspace_id" = ${ref.workspaceId} and "merged_into_id" = ${ref.candidateId}
      union
      select c."id" from "candidates" c inner join merged m on c."merged_into_id" = m."id"
      where c."workspace_id" = ${ref.workspaceId}
    )
    select "id" from merged where "id" <> ${ref.candidateId}
  `)) as unknown as Array<{ id: string }>;
  return rows.map((row) => row.id);
}

/** Every document of the candidate that erasure removes: associated, requested or made from a file. */
export async function candidateDocumentIds(
  executor: Executor,
  ref: CandidateRef,
  applicationIds: readonly string[],
): Promise<string[]> {
  const requested = await executor
    .select({ documentId: documentRequests.documentId })
    .from(documentRequests)
    .where(
      and(
        eq(documentRequests.workspaceId, ref.workspaceId),
        or(
          eq(documentRequests.candidateId, ref.candidateId),
          applicationIds.length > 0
            ? inArray(documentRequests.applicationId, [...applicationIds])
            : undefined,
        ),
      ),
    );
  const fromFiles = await executor
    .select({ id: documents.id })
    .from(documents)
    .innerJoin(candidateFiles, eq(candidateFiles.id, documents.legacyCandidateFileId))
    .where(
      and(
        eq(documents.workspaceId, ref.workspaceId),
        eq(candidateFiles.workspaceId, ref.workspaceId),
        eq(candidateFiles.candidateId, ref.candidateId),
      ),
    );
  return [
    ...new Set(
      [
        ...(await associatedDocumentIds(executor, ref, applicationIds)),
        ...requested.map((row) => row.documentId),
        ...fromFiles.map((row) => row.id),
      ].filter((id): id is string => Boolean(id)),
    ),
  ];
}
