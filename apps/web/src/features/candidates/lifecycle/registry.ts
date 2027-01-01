import "server-only";

import { personOf, relatedRecordsOf } from "../retention-copies";
import type { PayloadMatches } from "../retention-team-text";
import type {
  AccessContext,
  AccessSection,
  CandidateLifecycle,
  CandidateRef,
  EraseContext,
  ExportContext,
  MergeContext,
  RemovalContext,
  StorageContext,
  Tx,
} from "./contract";
import { addressesWithOwn, applicationIdsOf, associatedDocumentIds, mergedIdsOf } from "./context";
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
import { retentionUnitsLifecycle } from "./retention-units";
import { savedViewsLifecycle } from "./saved-views";
import { schedulingLifecycle } from "./scheduling";
import { selfServiceLifecycle } from "./self-service";

/**
 * Every domain, in the order its hooks run. A hook may rely on what was read
 * into its context before the first one ran. `applications` comes first because
 * moving an application carries the rows that reference it (ON UPDATE
 * CASCADE); `retention-units` sits between the assistant and the automations
 * for the reasons it states.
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
  integrationsLifecycle,
  assistantLifecycle,
  retentionUnitsLifecycle,
  automationsLifecycle,
  importsLifecycle,
  bulkLifecycle,
  savedViewsLifecycle,
  privacyLifecycle,
  coreLifecycle,
  outsideLifecycle,
];

export async function mergeDomains(context: MergeContext) {
  for (const entry of CANDIDATE_LIFECYCLE) await entry.merge?.(context);
}

/** Idempotent. The retention modules call it inside their transaction. */
export async function anonymizeDomains(context: RemovalContext) {
  for (const entry of CANDIDATE_LIFECYCLE) await entry.anonymize?.(context);
}

export async function anonymizationStorageKeys(context: StorageContext): Promise<string[]> {
  const keys: string[] = [];
  for (const { storageKeys } of CANDIDATE_LIFECYCLE) keys.push(...((await storageKeys?.anonymize?.(context)) ?? []));
  return keys;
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
  payloads: PayloadMatches,
  input: { processedBy: string; now: Date },
) {
  const applicationIds = await applicationIdsOf(tx, ref);
  const mergedIds = await mergedIdsOf(tx, ref);
  const context: EraseContext = {
    ...ref,
    ...input,
    ...(await relatedRecordsOf(tx, ref, applicationIds, await associatedDocumentIds(tx, ref, applicationIds))),
    tx,
    applicationIds,
    addresses: await addressesWithOwn(tx, ref),
    payloads,
    mergedIds,
    person: await personOf(tx, ref, [ref.candidateId, ...mergedIds]),
  };
  for (const entry of CANDIDATE_LIFECYCLE) await entry.erase?.(context);
}

export async function exportDomains(context: ExportContext): Promise<Record<string, unknown>> {
  const sections: Record<string, unknown> = {};
  for (const entry of CANDIDATE_LIFECYCLE) Object.assign(sections, await entry.export?.(context));
  return sections;
}

export function accessExportSections(context: AccessContext): AccessSection[] {
  return CANDIDATE_LIFECYCLE.flatMap((entry) => entry.accessExport?.(context) ?? []);
}
