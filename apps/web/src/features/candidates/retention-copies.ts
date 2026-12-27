import "server-only";

import { and, eq } from "drizzle-orm";

import { applications, db } from "@harly/db";

import { addressesOf, applicationIdsOf } from "./lifecycle/context";
import type { CandidateRef, PayloadMatches, Tx } from "./lifecycle/contract";
import {
  anonymizationStorageKeys,
  anonymizeDomains,
  purgeDomains,
  removalContext,
} from "./lifecycle/registry";

export { findCandidatePayloads } from "./lifecycle/registry";

/**
 * Personal data of a candidate that lives outside the `candidates` row. Each
 * domain of `lifecycle/` clears its own; anonymization keeps the application,
 * its outcome, its dates and its stage history for metrics.
 */

/**
 * Stored objects that would be left without a reference. Delete them before the
 * rows. `firstTime` adds the originals: documents, files and the photo.
 */
export async function candidateCopyStorageKeys(
  ref: CandidateRef,
  options: { firstTime?: boolean; executor?: typeof db | Tx } = {},
): Promise<string[]> {
  const executor = options.executor ?? db;
  return anonymizationStorageKeys(
    {
      ...ref,
      executor,
      applicationIds: await applicationIdsOf(executor, ref),
      addresses: await addressesOf(executor, ref),
    },
    { firstTime: options.firstTime ?? false },
  );
}

/**
 * Clear every copy, inside the caller's transaction. Idempotent unless
 * `firstTime`. Run it before the candidate's own email is redacted. Throws when
 * an application is open or hired again, so nothing of a live process is lost.
 */
export async function clearCandidateCopies(
  tx: Tx,
  input: CandidateRef & { payloads: PayloadMatches; firstTime?: boolean },
): Promise<{ documentIds: string[] }> {
  const { candidateId, workspaceId } = input;
  const locked = await tx
    .select({ status: applications.status })
    .from(applications)
    .where(and(eq(applications.workspaceId, workspaceId), eq(applications.candidateId, candidateId)))
    .for("update");
  if (locked.some((row) => row.status === "active" || row.status === "hired")) {
    throw new Error("The candidate has an open or hired application.");
  }
  const context = await removalContext(tx, { candidateId, workspaceId }, input.payloads);
  if (input.firstTime) await purgeDomains(context);
  await anonymizeDomains(context);
  return { documentIds: context.documentIds };
}
