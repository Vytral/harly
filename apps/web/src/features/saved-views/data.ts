import "server-only";

import { getWorkspaceContext } from "@/features/workspaces/context";
import { can } from "@/features/workspaces/permissions-server";

import { listSavedViewsFor } from "./service";
import type { SavedViewItem, SavedViewSurface } from "./shared";

/** The current member's saved views for a surface; empty without `candidates:view`. */
export async function listMySavedViews(surface: SavedViewSurface): Promise<SavedViewItem[]> {
  if (!(await can("candidates:view"))) return [];
  const { organization: workspace, user } = await getWorkspaceContext();
  return listSavedViewsFor({ workspaceId: workspace.id, userId: user.id }, surface);
}
