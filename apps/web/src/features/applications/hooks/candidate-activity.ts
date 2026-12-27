import "server-only";

import { and, eq, sql } from "drizzle-orm";

import { candidates } from "@harly/db";

import type { ApplicationHook } from "./types";

/**
 * A new application is activity on the person, though their row does not
 * change. A backdated application never moves them down, and `updated_at`
 * stays: the profile itself was not edited.
 */
export const candidateActivityHook: ApplicationHook = {
  name: "candidate-activity",
  created: {
    async inTransaction(tx, { workspaceId, application, candidate }) {
      await tx
        .update(candidates)
        .set({
          lastActivityAt: sql`greatest(coalesce(${candidates.lastActivityAt}, ${candidates.updatedAt}), ${application.appliedAt.toISOString()}::timestamptz)`,
          updatedAt: sql`${candidates.updatedAt}`,
        })
        .where(and(eq(candidates.workspaceId, workspaceId), eq(candidates.id, candidate.id)));
    },
  },
};
