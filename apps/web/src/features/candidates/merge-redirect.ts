import "server-only";

import { getWorkspaceContext } from "@/features/workspaces/context";
import { requireCandidatePermission } from "@/features/workspaces/permissions-server";

import { resolveMergedCandidateId } from "./merge";
import { isUuid } from "@/lib/is-uuid";

/**
 * The candidate an old link should open instead, or null: the link is not a
 * merged duplicate, or the viewer may not open the survivor (then the page
 * answers as for any unknown candidate).
 */
export async function resolveMergedCandidate(candidateId: string): Promise<string | null> {
  if (!isUuid(candidateId)) return null;
  const { organization: workspace } = await getWorkspaceContext();
  const target = await resolveMergedCandidateId(workspace.id, candidateId);
  if (!target) return null;
  try {
    await requireCandidatePermission("candidates:view", target);
  } catch {
    return null;
  }
  return target;
}
