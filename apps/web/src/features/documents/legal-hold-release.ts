import "server-only";

import { createHash } from "node:crypto";

import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";

import {
  candidateDeletionJobs,
  candidates,
  db,
  documentLegalHolds,
  workspaceSettings,
} from "@harly/db";

import { cleanupPending } from "@/features/candidates/retention";
import { candidateOwnedIds } from "@/features/candidates/retention-copies";
import {
  candidateDocuments,
  type CandidateDocuments,
  type RetentionReason,
} from "@/features/candidates/retention-documents";
import {
  candidatesOfTargets,
  hasApplicationIn,
  heldTargets,
  holdBlocks,
  inTalentPool,
  LEGAL_HOLD_GRACE_HOURS,
  liveTalentConsentUntil,
  periodEndsAt,
  periodOver,
  thresholdMonths,
  underLegalHold,
} from "@/features/candidates/retention-rules";
import { candidateScopeSql } from "@/features/search/scope";
import type { getRolePolicy } from "@/features/workspaces/permissions-server";

import { candidatesOfDocument } from "./legal-hold-people";
import { resolveDocumentAccessInScope } from "./scope-access";
import type { LegalHoldConsequences, LegalHoldPerson } from "./shared";

/**
 * What lifting a hold would let happen, to each person the document concerns.
 * It reads the same conditions as the retention job (`retention-rules.ts`).
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | Tx;
/** The role is resolved by the caller: a confirmation must not need a second connection. */
type Actor = { workspaceId: string; userId: string; roleKey: string; policy: Awaited<ReturnType<typeof getRolePolicy>> };

/** The people among `ids` the caller may see by name. */
async function visibleCandidates(executor: Executor, actor: Actor, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { policy } = actor;
  if (!policy.permissions.includes("candidates:view")) return new Set();
  const rows = await executor
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, actor.workspaceId),
        inArray(candidates.id, ids),
        candidateScopeSql(
          { workspaceId: actor.workspaceId, userId: actor.userId, permissions: policy.permissions, scope: policy.scope },
          candidates.id,
        ),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

type Facts = {
  id: string;
  first_name: string;
  last_name: string;
  anonymized: boolean;
  /** Set when a clean-up is still to come: it only takes what was there then. */
  cleanupBefore: Date | null;
  in_trash: boolean;
  in_pool: boolean;
  months: number;
  ends_at: string;
  past: boolean;
  active: boolean;
  hired: boolean;
  consent_until: string | null;
  other_hold: boolean;
  deletion_requested: "automatic" | "manual" | null;
};

async function factsOf(
  executor: Executor,
  workspaceId: string,
  ids: string[],
  holdId: string,
): Promise<Facts[]> {
  if (ids.length === 0) return [];
  // The clean-up condition names "candidates" itself.
  const cleanup = await executor
    .select({ id: candidates.id, anonymizedAt: candidates.anonymizedAt })
    .from(candidates)
    .where(and(inArray(candidates.id, ids), isNotNull(candidates.anonymizedAt), cleanupPending()));
  const pending = new Map(cleanup.map((row) => [row.id, row.anonymizedAt]));
  const id = sql`c."id"`;
  const rows = (await executor.execute(sql`
    select c."id" as id, c."first_name" as first_name, c."last_name" as last_name,
      c."anonymized_at" is not null as anonymized,
      c."deleted_at" is not null as in_trash,
      ${inTalentPool} as in_pool,
      ${thresholdMonths} as months,
      ${periodEndsAt} as ends_at,
      ${periodOver} as past,
      ${hasApplicationIn(id, "active")} as active,
      ${hasApplicationIn(id, "hired")} as hired,
      ${liveTalentConsentUntil(id)} as consent_until,
      ${underLegalHold(id, holdId)} as other_hold,
      (
        select case
          when bool_or(j."status" in ('pending', 'processing', 'failed')) then 'automatic'
          when count(*) > 0 then 'manual'
        end
        from ${candidateDeletionJobs} j
        where j."candidate_id" = c."id" and j."workspace_id" = c."workspace_id" and j."status" <> 'completed'
      ) as deletion_requested
    from "candidates" c
    inner join "workspace_settings" ws on ws."organization_id" = c."workspace_id"
    where c."workspace_id" = ${workspaceId}
      and c."id" = any(string_to_array(${ids.join(",")}, ',')::uuid[])
    order by c."id"
  `)) as unknown as Array<Omit<Facts, "cleanupBefore">>;
  return rows.map((row) => ({ ...row, cleanupBefore: pending.get(row.id) ?? null }));
}

async function personConsequences(
  executor: Executor,
  workspaceId: string,
  documentId: string,
  facts: Facts,
  retentionEnabled: boolean,
): Promise<LegalHoldPerson> {
  const ref = { candidateId: facts.id, workspaceId };
  // Somebody anonymized with nothing left to clean keeps everything they have.
  const documents: Pick<CandidateDocuments, "erase" | "keep"> =
    facts.anonymized && !facts.cleanupBefore
      ? { erase: [], keep: [] }
      : await candidateDocuments(executor, ref, await candidateOwnedIds(executor, ref), facts.cleanupBefore);
  const retainedReasons: Partial<Record<RetentionReason, number>> = {};
  for (const { reason } of documents.keep) retainedReasons[reason] = (retainedReasons[reason] ?? 0) + 1;

  // What stops the job, in the order it matters to the reader. The second pass
  // over somebody already anonymized runs with retention off too.
  const reasons: LegalHoldPerson["reasons"] = [];
  if (facts.anonymized && !facts.cleanupBefore) reasons.push("alreadyAnonymized");
  if (!retentionEnabled && !facts.anonymized) reasons.push("retentionOff");
  if (facts.other_hold) reasons.push("otherHold");
  if (facts.active) reasons.push("activeApplication");
  if (facts.hired) reasons.push("hired");
  if (facts.consent_until && !facts.anonymized) reasons.push("talentConsent");
  if (facts.in_trash && !facts.anonymized) reasons.push("inTrash");

  const kept = documents.keep.find((row) => row.id === documentId);
  return {
    candidateId: facts.id,
    name: `${facts.first_name} ${facts.last_name}`.trim(),
    willHappen: reasons.length === 0,
    cleanupOnly: facts.cleanupBefore !== null,
    reasons,
    pastPeriod: facts.past,
    periodEndsAt: new Date(facts.ends_at).toISOString(),
    months: facts.months,
    inTalentPool: facts.in_pool,
    consentUntil: facts.consent_until ? new Date(facts.consent_until).toISOString() : null,
    documentsErased: documents.erase.length,
    documentsKept: documents.keep.length,
    retainedReasons,
    thisDocument: documents.erase.includes(documentId) ? "erased" : kept ? "kept" : "untouched",
    thisDocumentReason: kept?.reason ?? null,
    deletionRequested: facts.deletion_requested,
    otherHoldDocuments: [],
    otherHoldHidden: false,
  };
}

/**
 * The consequences of lifting `hold`, as `actor` may see them. `token` stands
 * for everything they rest on: a confirmation carries it back, and is refused
 * when the state has moved since.
 */
export async function legalHoldConsequences(
  actor: Actor,
  hold: { id: string; documentId: string },
  executor: Executor = db,
): Promise<LegalHoldConsequences> {
  const [settings] = await executor
    .select({ enabled: workspaceSettings.dataRetentionEnabled })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, actor.workspaceId));
  const retentionEnabled = settings?.enabled ?? false;

  const ids = await candidatesOfDocument(executor, actor.workspaceId, hold.documentId);
  const visible = await visibleCandidates(executor, actor, ids);
  const facts = await factsOf(executor, actor.workspaceId, ids, hold.id);
  const people: LegalHoldPerson[] = [];
  for (const row of facts) {
    if (!visible.has(row.id)) continue;
    people.push(await personConsequences(executor, actor.workspaceId, hold.documentId, row, retentionEnabled));
  }
  const [others] = await executor
    .select({ count: sql<number>`count(*)::int` })
    .from(documentLegalHolds)
    .where(
      and(
        eq(documentLegalHolds.workspaceId, actor.workspaceId),
        eq(documentLegalHolds.documentId, hold.documentId),
        ne(documentLegalHolds.id, hold.id),
        holdBlocks('"document_legal_holds"'),
      ),
    );
  const otherHoldsOnDocument = others!.count;
  const hiddenPeople = ids.length - people.length;
  const state = {
    holdId: hold.id,
    retentionEnabled,
    otherHoldsOnDocument,
    hiddenPeople,
    // The date a period ends moves only with the record; "past" moves with time.
    people: people.map((person) => ({ ...person, name: undefined })),
  };
  return {
    holdId: hold.id,
    retentionEnabled,
    graceHours: LEGAL_HOLD_GRACE_HOURS,
    earliestAt: new Date(Date.now() + LEGAL_HOLD_GRACE_HOURS * 3_600_000).toISOString(),
    otherHoldsOnDocument,
    people,
    hiddenPeople,
    // Nobody approves what they cannot see.
    canConfirm: hiddenPeople === 0,
    token: createHash("sha256").update(JSON.stringify(state)).digest("hex"),
  };
}

/**
 * Say which documents keep protecting people, naming only those the caller can
 * open. Apart from the calculation: it decides nothing, and it takes its own
 * connections.
 */
export async function withOtherHoldDocuments(
  actor: Actor,
  consequences: LegalHoldConsequences,
): Promise<LegalHoldConsequences> {
  const held = consequences.people.filter((person) => person.reasons.includes("otherHold"));
  if (held.length === 0) return consequences;
  const rows = (await db.execute(sql`
    select distinct found.id as "candidateId", d."id" as id, d."name" as name
    from (${candidatesOfTargets(
      sql`select * from (${heldTargets(consequences.holdId)}) t`,
      sql`, target.document`,
    )}) found
    inner join "documents" d on d."id" = found.document and d."workspace_id" = ${actor.workspaceId}
    where found.id = any(string_to_array(${held.map((person) => person.candidateId).join(",")}, ',')::uuid[])
    order by d."name", d."id"
  `)) as unknown as Array<{ candidateId: string; id: string; name: string }>;
  const visible = new Set<string>();
  for (const id of new Set(rows.map((row) => row.id))) {
    const access = await resolveDocumentAccessInScope({
      documentId: id,
      workspaceId: actor.workspaceId,
      userId: actor.userId,
      roleKey: actor.roleKey,
    });
    if (access) visible.add(id);
  }
  return {
    ...consequences,
    people: consequences.people.map((person) => {
      const theirs = rows.filter((row) => row.candidateId === person.candidateId);
      return {
        ...person,
        otherHoldDocuments: theirs.filter((row) => visible.has(row.id)).map(({ id, name }) => ({ id, name })),
        otherHoldHidden: theirs.some((row) => !visible.has(row.id)),
      };
    }),
  };
}
