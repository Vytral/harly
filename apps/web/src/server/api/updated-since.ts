import "server-only";

import { and, asc, gte, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { z } from "zod";

import { ApiError, type PaginationMeta } from "@harly/api";

/**
 * Keyset pagination over (updated_at, id), oldest change first, used when a list
 * is asked for `updatedSince`. A row changed during the walk moves ahead of the
 * cursor, so it is never missed; if it had already been returned it comes back
 * with its new state.
 *
 * The cursor keeps the database's microseconds: a `Date` holds milliseconds, and
 * a truncated key would skip or repeat rows that differ only below that.
 */
export type UpdatedPosition = { updatedAt: string; id: string };

export type UpdatedSince = { since: string; cursor: UpdatedPosition | null };

/** Selected next to the row so the cursor can be built from it. */
export function updatedKey(column: AnyColumn) {
  return sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

const positionSchema = z.object({
  updatedAt: z.iso.datetime(),
  id: z.uuid(),
});

export function updatedSinceFrom(
  since: string | undefined,
  cursor: string | undefined,
): UpdatedSince | undefined {
  if (!since) return undefined;
  if (!cursor) return { since, cursor: null };
  try {
    return {
      since,
      cursor: positionSchema.parse(
        JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
      ),
    };
  } catch {
    throw ApiError.badRequest("Invalid `cursor`.");
  }
}

export function updatedSinceWhere(
  filter: UpdatedSince,
  updatedAt: AnyColumn,
  id: AnyColumn,
): SQL {
  const after = filter.cursor
    ? sql`(${updatedAt}, ${id}) > (${filter.cursor.updatedAt}::timestamptz, ${filter.cursor.id}::uuid)`
    : undefined;
  return and(gte(updatedAt, sql`${filter.since}::timestamptz`), after)!;
}

export function updatedSinceOrder(updatedAt: AnyColumn, id: AnyColumn) {
  return [asc(updatedAt), asc(id)] as const;
}

/** `paginate` for rows fetched with `limit + 1` in (updated_at, id) order. */
export function paginateUpdated<T extends { id: string; updatedKey?: string }>(
  rows: T[],
  limit: number,
): { items: T[]; meta: PaginationMeta } {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items.at(-1);
  return {
    items,
    meta: {
      hasMore,
      limit,
      nextCursor:
        hasMore && last
          ? Buffer.from(
              JSON.stringify({ updatedAt: last.updatedKey, id: last.id }),
            ).toString("base64url")
          : null,
    },
  };
}
