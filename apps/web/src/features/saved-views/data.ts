import "server-only";

import { viewActorIfAllowed } from "./actor";
import { listSavedViewsFor } from "./service";
import type { SavedViewItem, SavedViewSurface } from "./shared";

/** The views the current member can open on a list; empty without its permission. */
export async function listMySavedViews(surface: SavedViewSurface): Promise<SavedViewItem[]> {
  const actor = await viewActorIfAllowed(surface);
  return actor ? listSavedViewsFor(actor, surface) : [];
}
