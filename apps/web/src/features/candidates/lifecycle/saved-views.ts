import "server-only";

import { eq } from "drizzle-orm";

import { savedViews } from "@harly/db";

import { MAX_SAVED_VIEW_NAME_LENGTH, normalizeViewName } from "@/features/saved-views/shared";

import { excluded, handled, type CandidateLifecycle, type RemovalContext } from "./contract";
import { withoutPersonInName } from "./view-names";

/**
 * A view's name is free text, and somebody may have named one after a person.
 * The view stays, private or shared, without them in its name.
 */
async function renameViews({ tx, workspaceId, person }: RemovalContext) {
  const views = await tx
    .select({ id: savedViews.id, userId: savedViews.userId, surface: savedViews.surface, name: savedViews.name })
    .from(savedViews)
    .where(eq(savedViews.workspaceId, workspaceId))
    .for("update");
  // Names are unique per person and list, whatever the case.
  const key = (view: { userId: string; surface: string }, name: string) =>
    JSON.stringify([view.userId, view.surface, name.toLowerCase()]);
  const taken = new Set(views.map((view) => key(view, view.name)));
  for (const view of views) {
    const cleaned = withoutPersonInName(view.name, person);
    if (cleaned === null) continue;
    let name = normalizeViewName(cleaned);
    for (let n = 2; taken.has(key(view, name)); n += 1) {
      const suffix = ` ${n}`;
      name = `${normalizeViewName(cleaned).slice(0, MAX_SAVED_VIEW_NAME_LENGTH - suffix.length)}${suffix}`;
    }
    taken.add(key(view, name));
    await tx.update(savedViews).set({ name }).where(eq(savedViews.id, view.id));
  }
}

export const savedViewsLifecycle: CandidateLifecycle = {
  domain: "saved-views",
  tables: {
    saved_views: {
      merge: excluded("a member's own label; the record that survives keeps its name"),
      anonymize: handled,
      erase: handled,
      export: excluded("teammates' saved list filters"),
      accessExport: excluded("teammates' saved list filters; only a label they typed may name the person"),
    },
  },
  anonymize: renameViews,
  erase: renameViews,
};
