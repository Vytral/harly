"use server";

import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { candidates, db } from "@harly/db";

import { listOpenJobs, type OpenJob } from "@/features/pool/data";
import { listMySavedViews } from "@/features/saved-views/data";
import { SAVED_VIEW_SURFACES, savedViewHref, type SavedViewSurface } from "@/features/saved-views/shared";
import { requireCandidatePermission, requirePermission } from "@/features/workspaces/permissions-server";

/** What the palette asks for only when it needs it. */

export type PaletteView = { id: string; surface: SavedViewSurface; name: string; href: string };

/** The saved views the viewer may open, across the lists they may open. */
export async function paletteViewsAction(): Promise<PaletteView[]> {
  const lists = await Promise.all(
    SAVED_VIEW_SURFACES.map(async (surface) =>
      (await listMySavedViews(surface)).flatMap((view) =>
        view.name
          ? [{ id: view.id, surface, name: view.name, href: savedViewHref(surface, view.query) }]
          : [],
      ),
    ),
  );
  return lists.flat();
}

export type AssignTarget = { id: string; name: string; email: string; jobs: OpenJob[] };

/**
 * What the "assign to job" dialog needs for one person, or null when the viewer
 * may not do it. The assignment itself checks everything again.
 */
export async function assignTargetAction(candidateId: string): Promise<AssignTarget | null> {
  const id = z.string().uuid().safeParse(candidateId);
  if (!id.success) return null;
  const { organization } = await requirePermission("candidates:edit");
  try {
    await requireCandidatePermission("candidates:edit", id.data);
    const [row] = await db
      .select({ firstName: candidates.firstName, lastName: candidates.lastName, email: candidates.email })
      .from(candidates)
      .where(
        and(
          eq(candidates.id, id.data),
          eq(candidates.workspaceId, organization.id),
          isNull(candidates.deletedAt),
          isNull(candidates.anonymizedAt),
        ),
      )
      .limit(1);
    if (!row) return null;
    return {
      id: id.data,
      name: `${row.firstName} ${row.lastName}`,
      email: row.email,
      jobs: await listOpenJobs(),
    };
  } catch {
    return null;
  }
}
