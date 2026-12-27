import "server-only";

import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";

import {
  applications,
  candidateFiles,
  candidateNotes,
  candidates,
  documentAssociations,
  documentRequests,
  documents,
  interviews,
  offers,
  scorecards,
  signatureEnvelopes,
  tasks,
} from "@harly/db";

import type { CandidateRef, Executor, TeamRecords } from "./contract";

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
 * Every address this candidate used, lowercased. Read before the redaction. An
 * address another candidate record also has, or a teammate who once applied, is
 * left out: deleting by it would remove mail that is not about this candidate.
 * Erasure always includes the record's own address (`includeOwn`).
 */
export async function addressesOf(
  executor: Executor,
  ref: CandidateRef,
  options: { includeOwn?: boolean } = {},
): Promise<string[]> {
  const rows = (await executor.execute(sql`
    with own as (
      select lower(c."email") as email, true as current from "candidates" c
      where c."id" = ${ref.candidateId} and c."workspace_id" = ${ref.workspaceId}
      union
      select lower(a."snapshot"->>'email'), false from "applications" a
      where a."candidate_id" = ${ref.candidateId} and a."workspace_id" = ${ref.workspaceId}
    )
    select distinct own.email from own
    where own.email is not null and own.email <> ''
      and (
        (own.current and ${options.includeOwn ?? false})
        or (
          not exists (
            select 1 from "candidates" other
            where other."workspace_id" = ${ref.workspaceId}
              and other."id" <> ${ref.candidateId}
              and lower(other."email") = own.email
          )
          and not exists (select 1 from "user" teammate where lower(teammate."email") = own.email)
        )
      )
    order by own.email
  `)) as unknown as Array<{ email: string }>;
  return rows.map((row) => row.email);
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

/** Interviews, offers, scorecards, notes and tasks: the ids payloads refer to. */
export async function teamRecordIds(
  executor: Executor,
  ref: CandidateRef,
  applicationIds: readonly string[],
): Promise<TeamRecords> {
  const { candidateId, workspaceId } = ref;
  const ids = async (table: typeof interviews | typeof offers | typeof scorecards | typeof candidateNotes) =>
    (
      await executor
        .select({ id: table.id })
        .from(table)
        .where(and(eq(table.workspaceId, workspaceId), eq(table.candidateId, candidateId)))
    ).map((row) => row.id);

  const interviewIds = await ids(interviews);
  const offerIds = await ids(offers);
  const taskRows = await executor
    .select({ id: tasks.id, title: tasks.title })
    .from(tasks)
    .where(
      and(
        eq(tasks.workspaceId, workspaceId),
        or(
          eq(tasks.candidateId, candidateId),
          // A task filed under another candidate stays theirs.
          and(
            isNull(tasks.candidateId),
            or(
              applicationIds.length > 0 ? inArray(tasks.applicationId, [...applicationIds]) : undefined,
              interviewIds.length > 0 ? inArray(tasks.interviewId, interviewIds) : sql`false`,
            ),
          ),
        ),
      ),
    );
  return {
    interviewIds,
    offerIds,
    tasks: taskRows,
    all: [
      ...interviewIds,
      ...offerIds,
      ...(await ids(scorecards)),
      ...(await ids(candidateNotes)),
      ...taskRows.map((row) => row.id),
    ],
  };
}

/**
 * Documents an earlier anonymization already deleted: their activity entries
 * are still there, and only these records say they were the candidate's.
 */
async function deletedDocumentIdsOf(
  executor: Executor,
  ref: CandidateRef,
  offerIds: readonly string[],
): Promise<string[]> {
  const fromOffers =
    offerIds.length > 0
      ? await executor
          .select({ id: signatureEnvelopes.documentId })
          .from(signatureEnvelopes)
          .where(
            and(
              eq(signatureEnvelopes.workspaceId, ref.workspaceId),
              inArray(signatureEnvelopes.offerId, [...offerIds]),
            ),
          )
      : [];
  const fromTimeline = (await executor.execute(sql`
    select "metadata"->>'documentId' as id from "activity_events"
    where "workspace_id" = ${ref.workspaceId}
      and "entity_type" = 'candidate' and "entity_id" = ${ref.candidateId}
  `)) as unknown as Array<{ id: string | null }>;
  const ids = [...fromOffers, ...fromTimeline]
    .map((row) => row.id)
    .filter((id): id is string => /^[0-9a-f-]{36}$/i.test(id ?? ""));
  if (ids.length === 0) return [];
  const existing = await executor
    .select({ id: documents.id })
    .from(documents)
    .where(inArray(documents.id, ids));
  return ids.filter((id) => !existing.some((row) => row.id === id));
}

/** Every id a stored copy may use for this candidate. */
export async function relatedRecordsOf(
  executor: Executor,
  ref: CandidateRef,
  applicationIds: readonly string[],
) {
  const records = await teamRecordIds(executor, ref, applicationIds);
  const documentIds = [
    ...new Set([
      ...(await associatedDocumentIds(executor, ref, applicationIds)),
      ...(await deletedDocumentIdsOf(executor, ref, records.offerIds)),
    ]),
  ];
  return {
    records,
    documentIds,
    relatedIds: [ref.candidateId, ...applicationIds, ...records.all, ...documentIds],
  };
}

/** Records that were merged into this one. */
export async function mergedIdsOf(executor: Executor, ref: CandidateRef): Promise<string[]> {
  const rows = await executor
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, ref.workspaceId),
        eq(candidates.mergedIntoId, ref.candidateId),
      ),
    );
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
