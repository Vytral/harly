import "server-only";

import { sql, type SQL } from "drizzle-orm";

import { OFFER_DOCUMENT_TARGET_TYPES } from "@harly/db/document-targets";

import { targetTypes } from "./retention-documents";

/**
 * The conditions of automatic retention, shared by the job and by what is shown
 * before a legal hold is lifted.
 */

/** How long after a hold is lifted nothing is erased, so a mistake can be undone with a new hold. */
export const LEGAL_HOLD_GRACE_HOURS = 24;

/**
 * Whether the hold `alias` still protects: active, released without letting
 * retention apply (every release made before 0.7), or lifted moments ago.
 */
export function holdBlocks(alias: string): SQL {
  const h = sql.raw(alias);
  return sql`(${h}."released_at" is null or ${h}."retention_resumed_at" is null
    or ${h}."retention_resumed_at" > now() - make_interval(hours => ${LEGAL_HOLD_GRACE_HOURS}))`;
}

/**
 * The candidates behind rows of (type, id): the person's own documents, and
 * those of their applications and offers.
 */
export function candidatesOfTargets(targets: SQL, carry: SQL = sql``): SQL {
  return sql`
    with target as materialized (${targets})
    select id${carry} from target where type = 'candidate'
    union all
    select a."candidate_id"${carry} from target inner join "applications" a on a."id" = target.id
      where target.type = 'application'
    union all
    select o."candidate_id"${carry} from target inner join "offers" o on o."id" = target.id
      where target.type in (${targetTypes(OFFER_DOCUMENT_TARGET_TYPES)})`;
}

/**
 * Everybody with a document under a hold that still blocks. A set to compare
 * against, computed once: a check per candidate reads every hold for each of
 * them. `lifting` is a hold to look past, to say what lifting it would leave.
 */
export function heldCandidateIds(lifting?: string): SQL {
  return candidatesOfTargets(heldTargets(lifting));
}

/** What those holds are filed under, with the document each one is on. */
export function heldTargets(lifting?: string): SQL {
  return sql`
    select da."target_type" as type, da."target_id" as id, h."document_id" as document
    from "document_legal_holds" h
    inner join "document_associations" da
      on da."document_id" = h."document_id" and da."workspace_id" = h."workspace_id"
    where da."target_id" is not null and ${holdBlocks("h")}
      and ${lifting ? sql`h."id" <> ${lifting}::uuid` : sql`true`}`;
}

export const underLegalHold = (candidateId: SQL, lifting?: string) =>
  sql`${candidateId} in (${heldCandidateIds(lifting)})`;

export const hasApplicationIn = (candidateId: SQL, ...statuses: Array<"active" | "hired">) => sql`exists (
  select 1 from "applications" a where a."candidate_id" = ${candidateId} and a."status" in (${targetTypes(statuses)})
)`;

export const openOrHired = (candidateId: SQL) => hasApplicationIn(candidateId, "active", "hired");

/**
 * Whether the talent consent `alias` counts: neither withdrawn, superseded nor
 * expired. One rule for retention, the talent pool and bulk email.
 */
export function consentIsLive(alias: string): SQL {
  const c = sql.raw(alias);
  return sql`(${c}."withdrawn_at" is null and ${c}."superseded_at" is null and ${c}."expires_at" > now())`;
}

/** A live consent moves the automatic retention date. It blocks nothing a person asks for. */
export function liveTalentConsentUntil(candidateId: SQL): SQL {
  return sql`(
    select max(tc."expires_at") from "talent_consents" tc
    where tc."candidate_id" = ${candidateId} and ${consentIsLive("tc")}
  )`;
}

export const hasLiveTalentConsent = (candidateId: SQL) =>
  sql`${liveTalentConsentUntil(candidateId)} is not null`;

/** For a query over `"candidates" c` joined to `"workspace_settings" ws`. */
export const inTalentPool = sql`exists (
  select 1 from "pool_entries" pe
  where pe."candidate_id" = c."id" and pe."removed_at" is null
)`;

export const thresholdMonths = sql`case when ${inTalentPool}
  then ws."data_retention_talent_pool_months"
  else ws."data_retention_applicants_months"
end`;

const lastChange = sql`greatest(
  c."updated_at",
  coalesce((select max(a."updated_at") from "applications" a where a."candidate_id" = c."id"), c."updated_at")
)`;

const thresholdInterval = sql`((${thresholdMonths})::text || ' months')::interval`;

export const periodOver = sql`${lastChange} <= now() - ${thresholdInterval}`;

/** For display. At the end of a month it can name a date a few days before `periodOver` turns true. */
export const periodEndsAt = sql`${lastChange} + ${thresholdInterval}`;
