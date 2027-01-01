import "server-only";

import { and, eq, isNull } from "drizzle-orm";

import { candidates, db } from "@harly/db";

import { getWorkspaceContext } from "@/features/workspaces/context";
import { requireCandidatePermission } from "@/features/workspaces/permissions-server";
import { getWorkspaceAiStatus } from "@/lib/ai/config";

/**
 * The name a tab may carry for this candidate, or null: the viewer may not open
 * the profile, or the workspace hides identities until the reviewer asks (a
 * title would show the name in the tab and the history).
 */
export async function getCandidateTitleName(candidateId: string): Promise<string | null> {
  const { organization } = await getWorkspaceContext();
  await requireCandidatePermission("candidates:view", candidateId);
  if ((await getWorkspaceAiStatus(organization.id)).resumeAnonymization) return null;
  const [row] = await db
    .select({ firstName: candidates.firstName, lastName: candidates.lastName })
    .from(candidates)
    .where(
      and(
        eq(candidates.id, candidateId),
        eq(candidates.workspaceId, organization.id),
        isNull(candidates.deletedAt),
      ),
    )
    .limit(1);
  return row ? `${row.firstName} ${row.lastName}`.trim() || null : null;
}
