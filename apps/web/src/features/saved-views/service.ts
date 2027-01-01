import "server-only";

import { and, asc, count, eq, or, sql, type SQL } from "drizzle-orm";

import { db, member, savedViews, user } from "@harly/db";

import { isUnrestrictedScope, type WorkspaceSearchActor } from "@/features/search/scope";

import { resolveViewQueries } from "./references";
import {
  MAX_SAVED_VIEWS_PER_SURFACE,
  UNAVAILABLE_ID,
  UNAVAILABLE_VALUE,
  normalizeViewName,
  sanitizeViewQuery,
  type SavedViewErrorCode,
  type SavedViewItem,
  type SavedViewSurface,
} from "./shared";

/**
 * Saved views of one workspace. A member always manages their own. A shared
 * view is also listed for everyone who may open the list; its author keeps
 * managing it while they may publish, and workspace owners and admins can
 * manage it too. The caller checks the list's own read permission.
 */

export type ViewActor = {
  search: WorkspaceSearchActor;
  /** May share a view with the team (`candidates:edit`). */
  canPublish: boolean;
  /** Workspace owner or admin. */
  isAdmin: boolean;
};

type Db = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export class SavedViewError extends Error {
  constructor(readonly reason: SavedViewErrorCode) {
    super(reason);
    this.name = "SavedViewError";
  }
}

const isShared = (visibility: string | null) => visibility === "workspace";

/** One row per person and list points at the view it opens with. */
const defaultSurface = (surface: SavedViewSurface) => `default:${surface}`;

function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if ((current as { code?: string }).code === "23505") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** The version the client holds, at the precision it can hold. */
const versionIs = (version: string) =>
  sql`date_trunc('milliseconds', ${savedViews.updatedAt}) = ${version}::timestamptz`;

function visibleTo(actor: ViewActor): SQL {
  return and(
    eq(savedViews.workspaceId, actor.search.workspaceId),
    or(eq(savedViews.userId, actor.search.userId), eq(savedViews.visibility, "workspace")),
  )!;
}

export async function listSavedViewsFor(
  actor: ViewActor,
  surface: SavedViewSurface,
): Promise<SavedViewItem[]> {
  const { workspaceId, userId } = actor.search;
  const [rows, [pointer]] = await Promise.all([
    db
      .select({
        id: savedViews.id,
        name: savedViews.name,
        query: savedViews.query,
        visibility: savedViews.visibility,
        userId: savedViews.userId,
        updatedAt: savedViews.updatedAt,
        authorName: user.name,
        authorMember: member.id,
      })
      .from(savedViews)
      .innerJoin(user, eq(user.id, savedViews.userId))
      .leftJoin(
        member,
        and(eq(member.userId, savedViews.userId), eq(member.organizationId, savedViews.workspaceId)),
      )
      .where(and(visibleTo(actor), eq(savedViews.surface, surface)))
      .orderBy(asc(sql`lower(${savedViews.name})`), asc(savedViews.id)),
    db
      .select({ viewId: savedViews.query })
      .from(savedViews)
      .where(
        and(
          eq(savedViews.workspaceId, workspaceId),
          eq(savedViews.userId, userId),
          eq(savedViews.surface, defaultSurface(surface)),
        ),
      )
      .limit(1),
  ]);
  const resolved = await resolveViewQueries(
    actor.search,
    surface,
    rows.map((row) => ({ query: row.query, shared: isShared(row.visibility) })),
  );
  const restricted = !isUnrestrictedScope(actor.search.scope);

  return rows.map((row, index) => {
    const { query, missing } = resolved[index]!;
    const mine = row.userId === userId;
    const shared = isShared(row.visibility);
    const hidden = shared && !mine && restricted && missing.length > 0;
    const manages = mine || actor.isAdmin;
    const authorGone = row.authorMember === null;
    return {
      id: row.id,
      name: hidden ? null : row.name,
      query,
      shared,
      mine,
      authorName: row.authorName,
      authorGone,
      version: row.updatedAt.toISOString(),
      missing,
      isDefault: pointer?.viewId === row.id,
      canEdit: !hidden && (shared ? actor.isAdmin || (mine && actor.canPublish) : mine),
      canDelete: manages,
      canShare: !shared && mine && actor.canPublish,
      // Without its author a private view would be nobody's.
      canUnshare: shared && manages && !authorGone,
    };
  });
}

async function findView(actor: ViewActor, id: string, database: Db = db) {
  const [row] = await database
    .select({
      id: savedViews.id,
      surface: savedViews.surface,
      name: savedViews.name,
      query: savedViews.query,
      userId: savedViews.userId,
      visibility: savedViews.visibility,
    })
    .from(savedViews)
    .where(and(visibleTo(actor), eq(savedViews.id, id)))
    .limit(1);
  // Pointer rows are not views.
  if (!row || row.surface.startsWith("default:")) throw new SavedViewError("notFound");
  return { ...row, surface: row.surface as SavedViewSurface, shared: isShared(row.visibility) };
}

async function assertRoom(actor: ViewActor, surface: SavedViewSurface) {
  const [existing] = await db
    .select({ total: count() })
    .from(savedViews)
    .where(
      and(
        eq(savedViews.workspaceId, actor.search.workspaceId),
        eq(savedViews.userId, actor.search.userId),
        eq(savedViews.surface, surface),
      ),
    );
  if (Number(existing?.total ?? 0) >= MAX_SAVED_VIEWS_PER_SURFACE) throw new SavedViewError("limit");
}

/** A shared view must not be saved with values only a placeholder stands for. */
function assertShareable(query: string) {
  const values = [...new URLSearchParams(query).values()];
  if (values.includes(UNAVAILABLE_VALUE) || values.includes(UNAVAILABLE_ID)) {
    throw new SavedViewError("unavailableFilters");
  }
}

async function insertView(
  actor: ViewActor,
  values: { surface: SavedViewSurface; name: string; query: string; shared: boolean },
): Promise<{ id: string; name: string; query: string }> {
  await assertRoom(actor, values.surface);
  try {
    const [row] = await db
      .insert(savedViews)
      .values({
        workspaceId: actor.search.workspaceId,
        userId: actor.search.userId,
        surface: values.surface,
        name: values.name,
        query: values.query,
        visibility: values.shared ? "workspace" : "private",
        updatedAt: new Date(),
      })
      .returning({ id: savedViews.id, name: savedViews.name, query: savedViews.query });
    return row!;
  } catch (error) {
    if (isUniqueViolation(error)) throw new SavedViewError("duplicate");
    throw error;
  }
}

export async function createSavedView(
  actor: ViewActor,
  input: { surface: SavedViewSurface; name: string; search: string; shared?: boolean },
): Promise<{ id: string; name: string; query: string }> {
  const name = normalizeViewName(input.name);
  if (!name) throw new SavedViewError("name");
  const shared = input.shared === true;
  if (shared && !actor.canPublish) throw new SavedViewError("notAllowed");
  const query = sanitizeViewQuery(input.surface, input.search, { shared });
  if (shared) assertShareable(query);
  return insertView(actor, { surface: input.surface, name, query, shared });
}

/** A private copy, holding what the reader sees of the original. */
export async function duplicateSavedView(
  actor: ViewActor,
  input: { id: string; name: string },
): Promise<{ id: string; name: string; query: string }> {
  const name = normalizeViewName(input.name);
  if (!name) throw new SavedViewError("name");
  const view = await findView(actor, input.id);
  const [resolved] = await resolveViewQueries(actor.search, view.surface, [view]);
  return insertView(actor, {
    surface: view.surface,
    name,
    query: resolved!.query,
    shared: false,
  });
}

/**
 * Rename, replace the filters, share or unshare. `version` is the one the caller
 * saw: if someone wrote since, nothing changes.
 */
export async function updateSavedView(
  actor: ViewActor,
  input: { id: string; version: string; name?: string; search?: string; shared?: boolean },
): Promise<void> {
  const view = await findView(actor, input.id);
  const mine = view.userId === actor.search.userId;
  const shared = input.shared ?? view.shared;
  if (input.name !== undefined || input.search !== undefined) {
    const allowed = view.shared ? actor.isAdmin || (mine && actor.canPublish) : mine;
    if (!allowed) throw new SavedViewError("notAllowed");
  }
  if (input.shared === true && !view.shared && !(mine && actor.canPublish)) {
    throw new SavedViewError("notAllowed");
  }
  if (input.shared === false && view.shared) {
    if (!mine && !actor.isAdmin) throw new SavedViewError("notAllowed");
    const [author] = await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.userId, view.userId), eq(member.organizationId, actor.search.workspaceId)))
      .limit(1);
    if (!author) throw new SavedViewError("authorGone");
  }
  if (view.shared && !isUnrestrictedScope(actor.search.scope) && !mine) {
    const [resolved] = await resolveViewQueries(actor.search, view.surface, [view]);
    if (resolved!.missing.length > 0) throw new SavedViewError("notAllowed");
  }

  const name = input.name === undefined ? undefined : normalizeViewName(input.name);
  if (name === "") throw new SavedViewError("name");
  let query: string | undefined;
  if (input.search !== undefined) {
    query = sanitizeViewQuery(view.surface, input.search, { shared });
  } else if (input.shared === true && !view.shared) {
    query = sanitizeViewQuery(view.surface, view.query, { shared: true });
  }
  if (query !== undefined && shared) assertShareable(query);

  try {
    await db.transaction(async (tx) => {
      const [row] = await tx
        .update(savedViews)
        .set({
          ...(name === undefined ? {} : { name }),
          ...(query === undefined ? {} : { query }),
          ...(input.shared === undefined ? {} : { visibility: shared ? ("workspace" as const) : ("private" as const) }),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(savedViews.id, view.id),
            eq(savedViews.workspaceId, actor.search.workspaceId),
            versionIs(input.version),
          ),
        )
        .returning({ id: savedViews.id });
      if (!row) throw new SavedViewError("changed");
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new SavedViewError("duplicate");
    throw error;
  }
}

export async function deleteSavedView(actor: ViewActor, id: string): Promise<void> {
  await db.transaction(async (tx) => {
    const view = await findView(actor, id, tx);
    if (view.userId !== actor.search.userId && !actor.isAdmin) throw new SavedViewError("notAllowed");
    await tx.delete(savedViews).where(eq(savedViews.id, view.id));
    // Nobody's list should keep opening with a view that is gone.
    await tx
      .delete(savedViews)
      .where(
        and(
          eq(savedViews.workspaceId, actor.search.workspaceId),
          eq(savedViews.surface, defaultSurface(view.surface)),
          eq(savedViews.query, view.id),
        ),
      );
  });
}

/** `id: null` clears the person's default. Only their own is ever written. */
export async function setDefaultSavedView(
  actor: ViewActor,
  input: { surface: SavedViewSurface; id: string | null },
): Promise<void> {
  const { workspaceId, userId } = actor.search;
  if (input.id !== null) {
    const view = await findView(actor, input.id);
    if (view.surface !== input.surface) throw new SavedViewError("notFound");
  }
  if (input.id === null) {
    await db
      .delete(savedViews)
      .where(
        and(
          eq(savedViews.workspaceId, workspaceId),
          eq(savedViews.userId, userId),
          eq(savedViews.surface, defaultSurface(input.surface)),
        ),
      );
    return;
  }
  // The unique index on (workspace, user, surface, lower(name)) keeps it at one.
  await db.execute(sql`
    insert into ${savedViews} (workspace_id, user_id, surface, name, query)
    values (${workspaceId}, ${userId}, ${defaultSurface(input.surface)}, 'default', ${input.id})
    on conflict (workspace_id, user_id, surface, lower(name))
    do update set query = excluded.query, updated_at = now()
  `);
}
