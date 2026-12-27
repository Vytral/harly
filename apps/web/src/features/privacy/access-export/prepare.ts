import "server-only";

import { createHash } from "node:crypto";

import { and, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";

import { db, documentLegalHolds, evaluationCriteria, evaluationRubrics, member, user } from "@harly/db";

import { addressesWithOwn, candidateDocumentIds, mergedIdsOf } from "@/features/candidates/lifecycle/context";
import type { AccessFile, AccessRef, AccessSection } from "@/features/candidates/lifecycle/contract";
import { accessExportSections } from "@/features/candidates/lifecycle/registry";
import { asCandidateSees } from "@/features/portal/rejection-visibility";

import type { AccessExportAccess } from "./access";
import { SECTION_ORDER } from "./sections";

export type PreparedSection = AccessSection & { refs: AccessRef[]; attached: AccessFile[] };

export type PreparedExport = {
  sections: PreparedSection[];
  members: { userId: string; role: string; name: string; email: string }[];
  warnings: {
    heldRejection: boolean;
    privateCriteria: boolean;
    anonymized: boolean;
    legalHold: boolean;
  };
  /** Of exactly what `sections` holds: a download must match the review. */
  digest: string;
};

/** Versions of the candidate's jobs' criteria that have private criteria or guidance. */
async function privateRubrics(workspaceId: string, jobIds: string[]) {
  const rows = await db
    .select({ id: evaluationRubrics.id })
    .from(evaluationRubrics)
    .innerJoin(evaluationCriteria, eq(evaluationCriteria.rubricId, evaluationRubrics.id))
    .where(
      and(
        eq(evaluationRubrics.workspaceId, workspaceId),
        inArray(evaluationRubrics.jobId, jobIds),
        or(eq(evaluationCriteria.isPrivate, true), isNotNull(evaluationCriteria.description)),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

/** The sections of one candidate's export, not read yet. */
export async function accessSectionsOf(access: AccessExportAccess) {
  const { candidate, applications } = access;
  const workspaceId = access.context.organization.id;
  const ref = { workspaceId, candidateId: candidate.id };
  const applicationIds = applications.map((row) => row.id);

  const seen = new Map((await asCandidateSees(workspaceId, applications)).map((row) => [row.id, row.status]));
  const heldApplicationIds = new Set(
    applications.filter((row) => seen.get(row.id) !== row.status).map((row) => row.id),
  );

  const sections = accessExportSections({
    ...ref,
    email: candidate.email,
    addresses: await addressesWithOwn(db, ref),
    applicationIds,
    mergedIds: await mergedIdsOf(db, ref),
    heldApplicationIds,
    privateRubricIds: await privateRubrics(workspaceId, applications.map((row) => row.jobId)),
  });
  return { sections, heldApplicationIds };
}

export async function membersOf(workspaceId: string) {
  return db
    .select({ userId: member.userId, role: member.role, name: user.name, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.organizationId, workspaceId));
}

export async function prepareAccessExport(access: AccessExportAccess): Promise<PreparedExport> {
  const { candidate } = access;
  const workspaceId = access.context.organization.id;
  const ref = { workspaceId, candidateId: candidate.id };
  const applicationIds = access.applications.map((row) => row.id);
  const { sections: found, heldApplicationIds } = await accessSectionsOf(access);
  const order = (key: string) => (SECTION_ORDER as readonly string[]).indexOf(key);
  const sections: PreparedSection[] = [];
  // One at a time: a large candidate must not open forty queries at once.
  for (const section of [...found].sort((a, b) => order(a.key) - order(b.key))) {
    const refs = await section.list();
    const attached = refs.length && section.files ? await section.files() : [];
    sections.push({ ...section, refs, attached });
  }

  const documentIds = await candidateDocumentIds(db, ref, applicationIds);
  const holds = documentIds.length
    ? await db
        .select({ id: documentLegalHolds.id })
        .from(documentLegalHolds)
        .where(
          and(
            eq(documentLegalHolds.workspaceId, workspaceId),
            inArray(documentLegalHolds.documentId, documentIds),
            isNull(documentLegalHolds.releasedAt),
          ),
        )
        .limit(1)
    : [];

  const members = await membersOf(workspaceId);

  const flagged = (flag: string) => sections.some((section) => section.refs.some((row) => row.flags.includes(flag as never)));
  return {
    sections,
    members,
    warnings: {
      heldRejection: heldApplicationIds.size > 0,
      privateCriteria: flagged("private_criteria"),
      anonymized: Boolean(candidate.anonymizedAt),
      legalHold: holds.length > 0,
    },
    digest: createHash("sha256")
      .update(
        JSON.stringify([
          [...heldApplicationIds].sort(),
          sections.map((section) => [
            section.key,
            section.refs.map((row) => [row.id, row.version]),
            section.attached.map((file) => file.storageKey).sort(),
          ]),
        ]),
      )
      .digest("hex"),
  };
}
