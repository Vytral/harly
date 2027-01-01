import "server-only";

import { and, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";

import { auditLogs, db, documentLegalHolds, evaluationCriteria, evaluationRubrics, member, user } from "@harly/db";

import { addressesWithOwn, candidateDocumentIds, mergedIdsOf } from "@/features/candidates/lifecycle/context";
import type { AccessFile, AccessRef, AccessSection } from "@/features/candidates/lifecycle/contract";
import { accessExportSections } from "@/features/candidates/lifecycle/registry";
import { asCandidateSees } from "@/features/portal/rejection-visibility";
import { storage } from "@/lib/storage";

import type { AccessExportAccess } from "./access";
import { readAhead } from "./read-ahead";
import { ENTRY_BATCH, hashOf, sha256 } from "./hash";
import { MEMBER_KEY, type Member } from "./scrub";
import { SECTION_ORDER } from "./sections";

export type PreparedSection = AccessSection & {
  refs: AccessRef[];
  attached: (AccessFile & { hash: string | null })[];
  /** Of each entry's content as reviewed, by id. */
  hashes: Map<string, string>;
};

export type PreparedExport = {
  sections: PreparedSection[];
  members: Member[];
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

/**
 * The team, as the export has to name it: members, and people who have left but
 * did something here, so that their names follow the same rule.
 */
export async function peopleOf(workspaceId: string, referenced: Iterable<string>): Promise<Member[]> {
  const current = await db
    .select({ userId: member.userId, role: member.role, name: user.name, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.organizationId, workspaceId));
  const known = new Set(current.map((person) => person.userId));
  const actors = await db
    .selectDistinct({ id: auditLogs.actorId })
    .from(auditLogs)
    .where(eq(auditLogs.workspaceId, workspaceId));
  const left = [...new Set([...referenced, ...actors.map((row) => row.id ?? "")])].filter((id) => id && !known.has(id));
  const former = left.length
    ? await db.select({ userId: user.id, name: user.name, email: user.email }).from(user).where(inArray(user.id, left))
    : [];
  return [...current, ...former.map((person) => ({ ...person, role: "former" }))];
}

/** The ids of people an entry names. */
export function memberIdsIn(value: unknown, into: Set<string>, key = "") {
  if (Array.isArray(value)) for (const item of value) memberIdsIn(item, into, key);
  else if (value && typeof value === "object" && !(value instanceof Date)) {
    for (const [name, item] of Object.entries(value)) memberIdsIn(item, into, name);
  } else if (typeof value === "string" && (MEMBER_KEY.test(key) || key === "mentions")) into.add(value);
}

/** The bytes of a stored file, or null when they cannot be had. */
export const readStored = (storageKey: string): Promise<Uint8Array | null> =>
  storageKey ? storage.read(storageKey).catch(() => null) : Promise.resolve(null);

export async function prepareAccessExport(access: AccessExportAccess): Promise<PreparedExport> {
  const { candidate } = access;
  const workspaceId = access.context.organization.id;
  const ref = { workspaceId, candidateId: candidate.id };
  const applicationIds = access.applications.map((row) => row.id);
  const { sections: found, heldApplicationIds } = await accessSectionsOf(access);
  const order = (key: string) => (SECTION_ORDER as readonly string[]).indexOf(key);
  const sections: PreparedSection[] = [];
  const named = new Set<string>();
  const stored = new Map<string, { hash: string | null; size: number | null }>();
  // One section at a time: a large candidate must not open forty queries at
  // once, nor hold more than one batch of entries and a few files.
  for (const section of [...found].sort((a, b) => order(a.key) - order(b.key))) {
    const refs = await section.list();
    const hashes = new Map<string, string>();
    for (let start = 0; start < refs.length; start += ENTRY_BATCH) {
      for (const entry of await section.load(refs.slice(start, start + ENTRY_BATCH).map((row) => row.id))) {
        hashes.set(entry.id, hashOf(entry.fields));
        memberIdsIn(entry.fields, named);
      }
    }
    const files = refs.length && section.files ? await section.files() : [];
    const unread = [...new Map(files.filter((file) => !stored.has(file.storageKey)).map((file) => [file.storageKey, file])).values()];
    for await (const [file, bytes] of readAhead(unread, (item) => item.size, (item) => readStored(item.storageKey))) {
      stored.set(file.storageKey, { hash: bytes ? sha256(bytes) : null, size: bytes ? bytes.length : file.size });
    }
    const attached = files.map((file) => ({ ...file, ...stored.get(file.storageKey)! }));
    sections.push({ ...section, refs, hashes, attached });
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

  const members = await peopleOf(workspaceId, named);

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
    digest: hashOf([
      [...heldApplicationIds].sort(),
      [...members].sort((a, b) => a.userId.localeCompare(b.userId)),
      sections.map((section) => [
        section.key,
        section.refs.map((row) => [row.id, section.hashes.get(row.id) ?? null]),
        section.attached.map((file) => [file.entryId, file.name, file.storageKey, file.size, file.hash]).sort(),
      ]),
    ]),
  };
}
