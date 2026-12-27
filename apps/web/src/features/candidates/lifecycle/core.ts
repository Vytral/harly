import "server-only";

import { and, eq } from "drizzle-orm";

import { candidates } from "@harly/db";

import { handled, type CandidateLifecycle, type Executor, type CandidateRef } from "./contract";
import { workspaceStorageKeyFromUrl } from "./storage-key";

async function avatarOf(executor: Executor, ref: CandidateRef) {
  const [row] = await executor
    .select({ avatarUrl: candidates.avatarUrl })
    .from(candidates)
    .where(and(eq(candidates.id, ref.candidateId), eq(candidates.workspaceId, ref.workspaceId)));
  return row?.avatarUrl ?? null;
}

/**
 * The record itself. Each process changes it last, in its own file: merge.ts
 * wipes the duplicate and combines the profile, retention.ts redacts it,
 * data.ts deletes it and candidate-export.ts exports the profile.
 */
export const coreLifecycle: CandidateLifecycle = {
  domain: "candidate",
  tables: {
    candidates: { merge: handled, anonymize: handled, erase: handled, export: handled },
  },
  storageKeys: {
    async purge({ executor, workspaceId, candidateId }) {
      const url = await avatarOf(executor, { workspaceId, candidateId });
      const key = url ? workspaceStorageKeyFromUrl(workspaceId, url) : null;
      return key ? [key] : [];
    },
    async erase({ executor, workspaceId, candidateId }) {
      return { keys: [await avatarOf(executor, { workspaceId, candidateId })] };
    },
  },
};
