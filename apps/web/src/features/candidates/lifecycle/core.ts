import "server-only";

import { and, eq } from "drizzle-orm";

import { candidates, db } from "@harly/db";

import { columnsExcept, tableSection } from "./access-section";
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
    candidates: { merge: handled, anonymize: handled, erase: handled, export: handled, accessExport: handled },
  },
  accessExport(context) {
    const { workspaceId, candidateId } = context;
    const theirs = and(eq(candidates.id, candidateId), eq(candidates.workspaceId, workspaceId));
    return [
      tableSection(context, "profile", {
        table: candidates,
        where: theirs,
        columns: columnsExcept(candidates, "avatarUrl", "searchText"),
        async files() {
          const [row] = await db.select({ avatarUrl: candidates.avatarUrl }).from(candidates).where(theirs);
          const storageKey = row?.avatarUrl ? workspaceStorageKeyFromUrl(workspaceId, row.avatarUrl) : null;
          return storageKey
            ? [{ entryId: candidateId, storageKey, name: `photo.${storageKey.split(".").pop()}`, size: null }]
            : [];
        },
      }),
    ];
  },
  storageKeys: {
    async erase({ executor, workspaceId, candidateId }) {
      return { keys: [await avatarOf(executor, { workspaceId, candidateId })] };
    },
  },
};
