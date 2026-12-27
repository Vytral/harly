import "server-only";

import { resolveSearchActor } from "@/features/search/workspace-search";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { can, requirePermission } from "@/features/workspaces/permissions-server";

import type { ViewActor } from "./service";
import type { SavedViewSurface } from "./shared";

/** What one needs to open the list, and so to see its views. */
export const SURFACE_PERMISSION = {
  candidates: "candidates:view",
  pipeline: "candidates:view",
  tasks: "tasks:read",
  pool: "candidates:view",
} as const satisfies Record<SavedViewSurface, string>;

async function actor(): Promise<ViewActor> {
  const [search, canPublish, { roleKey }] = await Promise.all([
    resolveSearchActor(),
    can("candidates:edit"),
    getWorkspaceContext(),
  ]);
  return { search, canPublish, isAdmin: roleKey === "owner" || roleKey === "admin" };
}

/** Throws unless the caller may open the list. */
export async function requireViewActor(surface: SavedViewSurface): Promise<ViewActor> {
  await requirePermission(SURFACE_PERMISSION[surface]);
  return actor();
}

/** Null when the caller may not open the list. */
export async function viewActorIfAllowed(surface: SavedViewSurface): Promise<ViewActor | null> {
  return (await can(SURFACE_PERMISSION[surface])) ? actor() : null;
}
