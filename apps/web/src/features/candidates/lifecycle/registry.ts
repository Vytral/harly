import "server-only";

import { db } from "@harly/db";

import type {
  CandidateLifecycle,
  CandidateRef,
  EraseContext,
  ExportContext,
  MergeContext,
  PayloadMatches,
  PayloadSource,
  RemovalContext,
  StorageContext,
  Tx,
} from "./contract";
import { addressesOf, applicationIdsOf, mergedIdsOf, relatedRecordsOf } from "./context";
import { findPayloadMatches, mentionsCandidate } from "./payloads";
import { applicationsLifecycle } from "./applications";
import { assessmentLifecycle } from "./assessment";
import { assistantLifecycle } from "./assistant";
import { automationsLifecycle } from "./automations";
import { bulkLifecycle } from "./bulk";
import { commsLifecycle } from "./comms";
import { coreLifecycle } from "./core";
import { documentsLifecycle } from "./documents";
import { evaluationsLifecycle } from "./evaluations";
import { importsLifecycle } from "./imports";
import { integrationsLifecycle } from "./integrations";
import { messagingLifecycle } from "./messaging";
import { outsideLifecycle } from "./outside";
import { portalLifecycle } from "./portal";
import { privacyLifecycle } from "./privacy";
import { schedulingLifecycle } from "./scheduling";
import { selfServiceLifecycle } from "./self-service";

/**
 * Anonymization has two groups. The extended one (tags, tasks, offer and
 * request notes, pool and referral reasons, saved signature, assistant chats,
 * and the automation, AI and API copies, with their stored files) is switched
 * here as a whole.
 */
export const ANONYMIZE_EXTENDED_DATA = true;

/**
 * Every domain, in the order its hooks run. A hook may rely on what was read
 * into its context before the first one ran, not on another domain's rows:
 * `applications` comes first because moving an application carries the rows
 * that reference it (ON UPDATE CASCADE).
 */
export const CANDIDATE_LIFECYCLE: readonly CandidateLifecycle[] = [
  applicationsLifecycle,
  schedulingLifecycle,
  assessmentLifecycle,
  evaluationsLifecycle,
  documentsLifecycle,
  messagingLifecycle,
  portalLifecycle,
  selfServiceLifecycle,
  commsLifecycle,
  automationsLifecycle,
  integrationsLifecycle,
  assistantLifecycle,
  importsLifecycle,
  bulkLifecycle,
  privacyLifecycle,
  coreLifecycle,
  outsideLifecycle,
];

const PAYLOAD_SOURCES: PayloadSource[] = CANDIDATE_LIFECYCLE.flatMap((entry) => [...(entry.payloads ?? [])]);

export async function mergeDomains(context: MergeContext) {
  for (const entry of CANDIDATE_LIFECYCLE) await entry.merge?.(context);
}

/**
 * Find, for a batch of candidates and before any transaction, the stored
 * payloads that anonymization has to clear for each of them.
 */
export async function findCandidatePayloads(
  refs: readonly CandidateRef[],
  options: { includeOwnAddress?: boolean } = {},
): Promise<Map<string, PayloadMatches>> {
  const targets = [];
  for (const ref of refs) {
    const applicationIds = await applicationIdsOf(db, ref);
    const { relatedIds } = await relatedRecordsOf(db, ref, applicationIds);
    targets.push({ ...ref, relatedIds, addresses: await addressesOf(db, ref, { includeOwn: options.includeOwnAddress }) });
  }
  return findPayloadMatches(PAYLOAD_SOURCES, targets);
}

/**
 * Everything a removal reads before changing anything. Erasure also takes the
 * record's own address, even when another record shares it.
 */
export async function removalContext(
  tx: Tx,
  ref: CandidateRef,
  found: PayloadMatches,
  options: { includeOwnAddress?: boolean } = {},
): Promise<RemovalContext> {
  const applicationIds = await applicationIdsOf(tx, ref);
  const addresses = await addressesOf(tx, ref, { includeOwn: options.includeOwnAddress });
  const related = await relatedRecordsOf(tx, ref, applicationIds);
  return {
    ...ref,
    tx,
    applicationIds,
    addresses,
    ...related,
    mentions: mentionsCandidate({ ...ref, relatedIds: related.relatedIds, addresses }, found),
  };
}

/** Deletes done once, at the first anonymization. */
export async function purgeDomains(context: RemovalContext) {
  for (const entry of CANDIDATE_LIFECYCLE) await entry.purge?.(context);
}

/** Idempotent: clears every copy. Run it before the candidate row is redacted. */
export async function anonymizeDomains(context: RemovalContext) {
  for (const entry of CANDIDATE_LIFECYCLE) await entry.anonymize?.(context);
  if (!ANONYMIZE_EXTENDED_DATA) return;
  for (const entry of CANDIDATE_LIFECYCLE) await entry.anonymizeExtended?.(context);
}

export async function anonymizationStorageKeys(
  context: StorageContext,
  options: { firstTime: boolean },
): Promise<string[]> {
  const keys = new Set<string>();
  for (const { storageKeys } of CANDIDATE_LIFECYCLE) {
    for (const collect of [
      options.firstTime ? storageKeys?.purge : undefined,
      storageKeys?.anonymize,
      ANONYMIZE_EXTENDED_DATA ? storageKeys?.anonymizeExtended : undefined,
    ]) {
      for (const key of (await collect?.(context)) ?? []) keys.add(key);
    }
  }
  return [...keys];
}

export async function eraseStorageKeys(context: StorageContext) {
  const keys: (string | null)[] = [];
  const stats: Record<string, number> = {};
  for (const { storageKeys } of CANDIDATE_LIFECYCLE) {
    const found = await storageKeys?.erase?.(context);
    keys.push(...(found?.keys ?? []));
    Object.assign(stats, found?.stats);
  }
  return { keys, stats };
}

/**
 * Run every domain's erasure inside the caller's transaction, with the
 * candidate still in place. The caller deletes the candidate row afterwards,
 * which cascades to the rest.
 */
export async function eraseDomains(
  tx: Tx,
  ref: CandidateRef,
  found: PayloadMatches,
  input: { processedBy: string; now: Date },
) {
  const context: EraseContext = {
    ...(await removalContext(tx, ref, found, { includeOwnAddress: true })),
    mergedIds: await mergedIdsOf(tx, ref),
    ...input,
  };
  for (const entry of CANDIDATE_LIFECYCLE) await entry.erase?.(context);
}

export async function exportDomains(context: ExportContext): Promise<Record<string, unknown>> {
  const sections: Record<string, unknown> = {};
  for (const entry of CANDIDATE_LIFECYCLE) Object.assign(sections, await entry.export?.(context));
  return sections;
}
