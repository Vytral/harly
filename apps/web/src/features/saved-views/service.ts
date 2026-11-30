import "server-only";

import { and, asc, count, eq } from "drizzle-orm";

import { ApiError } from "@harly/api";
import { db, savedViews } from "@harly/db";

import {
  MAX_SAVED_VIEWS_PER_SURFACE,
  normalizeViewName,
  sanitizeViewQuery,
  type SavedViewItem,
  type SavedViewSurface,
} from "./shared";

/**
 * Per-user saved views. Always the caller's own rows: a view is just a filter
 * string applied through the viewer's own permissions and role scope, so it
 * is never shared (a colleague can share the URL, which is the same thing).
 * The caller must hold `candidates:view`; the action layer checks it.
 */

type Owner = { workspaceId: string; userId: string };

function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if ((current as { code?: string }).code === "23505") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

export async function listSavedViewsFor(
  owner: Owner,
  surface: SavedViewSurface,
): Promise<SavedViewItem[]> {
  return db
    .select({ id: savedViews.id, name: savedViews.name, query: savedViews.query })
    .from(savedViews)
    .where(
      and(
        eq(savedViews.workspaceId, owner.workspaceId),
        eq(savedViews.userId, owner.userId),
        eq(savedViews.surface, surface),
      ),
    )
    .orderBy(asc(savedViews.name));
}

export async function createSavedView(
  owner: Owner,
  input: { surface: SavedViewSurface; name: string; search: string },
): Promise<SavedViewItem> {
  const name = normalizeViewName(input.name);
  if (!name) throw ApiError.unprocessable("Give the view a name.");
  const query = sanitizeViewQuery(input.surface, input.search);

  const [existing] = await db
    .select({ total: count() })
    .from(savedViews)
    .where(
      and(
        eq(savedViews.workspaceId, owner.workspaceId),
        eq(savedViews.userId, owner.userId),
        eq(savedViews.surface, input.surface),
      ),
    );
  if (Number(existing?.total ?? 0) >= MAX_SAVED_VIEWS_PER_SURFACE) {
    throw ApiError.unprocessable(
      `You can keep up to ${MAX_SAVED_VIEWS_PER_SURFACE} saved views here. Delete one first.`,
    );
  }
  try {
    const [row] = await db
      .insert(savedViews)
      .values({
        workspaceId: owner.workspaceId,
        userId: owner.userId,
        surface: input.surface,
        name,
        query,
      })
      .returning({ id: savedViews.id, name: savedViews.name, query: savedViews.query });
    return row!;
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw ApiError.conflict("You already have a view with that name.");
    }
    throw error;
  }
}

export async function renameSavedView(
  owner: Owner,
  input: { id: string; name: string },
): Promise<SavedViewItem> {
  const name = normalizeViewName(input.name);
  if (!name) throw ApiError.unprocessable("Give the view a name.");
  try {
    const [row] = await db
      .update(savedViews)
      .set({ name, updatedAt: new Date() })
      .where(
        and(
          eq(savedViews.id, input.id),
          eq(savedViews.workspaceId, owner.workspaceId),
          eq(savedViews.userId, owner.userId),
        ),
      )
      .returning({ id: savedViews.id, name: savedViews.name, query: savedViews.query });
    if (!row) throw ApiError.notFound("View not found.");
    return row;
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw ApiError.conflict("You already have a view with that name.");
    }
    throw error;
  }
}

export async function deleteSavedView(owner: Owner, id: string): Promise<void> {
  const deleted = await db
    .delete(savedViews)
    .where(
      and(
        eq(savedViews.id, id),
        eq(savedViews.workspaceId, owner.workspaceId),
        eq(savedViews.userId, owner.userId),
      ),
    )
    .returning({ id: savedViews.id });
  if (deleted.length === 0) throw ApiError.notFound("View not found.");
}
