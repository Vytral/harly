import "server-only";

import { and, asc, getTableColumns, getTableName, inArray, type SQL } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";

import { db } from "@harly/db";

import type { AccessContext, AccessEntry, AccessFlag, AccessRef, AccessSection } from "./contract";

type Row = Record<string, unknown>;
type Columns = Record<string, AnyPgColumn>;
type IdTable = PgTable & { id: AnyPgColumn };

/** Every column of the table but the workspace and those named: secrets and plumbing. */
export function columnsExcept(table: PgTable, ...left: string[]): Columns {
  return Object.fromEntries(
    Object.entries(getTableColumns(table) as Columns).filter(([name]) => name !== "workspaceId" && !left.includes(name)),
  );
}

export function flagsOf(context: AccessContext, row: Row): AccessFlag[] {
  const flags: AccessFlag[] = [];
  if (context.heldApplicationIds.has(row.applicationId as string)) flags.push("held_rejection");
  if (context.privateRubricIds.has(row.rubricId as string)) flags.push("private_criteria");
  return flags;
}

export const version = (value: unknown): string =>
  value instanceof Date ? value.toISOString() : value === null || value === undefined ? "" : String(value);

/** One table's rows as a section. `where` scopes them to the candidate and the workspace. */
export function tableSection(
  context: AccessContext,
  key: string,
  options: {
    table: IdTable;
    where: SQL | undefined;
    columns?: Columns;
    /** More tables read through `extend`. */
    also?: string[];
    /** Readable names for the ids of a batch, by row id. */
    extend?: (rows: Row[]) => Promise<Map<string, Row>>;
    /** A flag of this table's own, from the columns it needs. */
    flags?: { columns: Columns; of: (row: Row) => AccessFlag[] };
    files?: AccessSection["files"];
  },
): AccessSection {
  const { table, where } = options;
  const all = getTableColumns(table) as Columns;
  const stamp = all.updatedAt ?? all.createdAt ?? all.occurredAt ?? all.id!;
  const ordered = all.createdAt ?? all.occurredAt ?? all.id!;
  return {
    key,
    tables: [getTableName(table), ...(options.also ?? [])],
    files: options.files,
    async list(): Promise<AccessRef[]> {
      const rows = await db
        .select({
          id: all.id!,
          version: stamp,
          ...(all.applicationId ? { applicationId: all.applicationId } : {}),
          ...(all.rubricId ? { rubricId: all.rubricId } : {}),
          ...options.flags?.columns,
        })
        .from(table)
        .where(where)
        .orderBy(asc(ordered), asc(all.id!));
      return (rows as Row[]).map((row) => ({
        id: String(row.id),
        version: version(row.version),
        flags: [...flagsOf(context, row), ...(options.flags?.of(row) ?? [])],
      }));
    },
    async load(ids): Promise<AccessEntry[]> {
      if (ids.length === 0) return [];
      const rows = (await db
        .select({ ...(options.columns ?? columnsExcept(table)), id: all.id! })
        .from(table)
        .where(and(where, inArray(all.id!, [...ids])))) as Row[];
      const extra = (await options.extend?.(rows)) ?? new Map<string, Row>();
      return inOrder(
        ids,
        rows.map((row) => ({ id: String(row.id), fields: { ...row, ...extra.get(String(row.id)) } })),
      );
    },
  };
}

export function inOrder(ids: readonly string[], entries: AccessEntry[]): AccessEntry[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/** A section whose few entries are built whole. */
export function listedSection(
  context: AccessContext,
  key: string,
  tables: string[],
  read: () => Promise<Array<AccessEntry & { version: string; flags?: AccessFlag[] }>>,
  files?: AccessSection["files"],
): AccessSection {
  let rows: ReturnType<typeof read> | undefined;
  const all = () => (rows ??= read());
  return {
    key,
    tables,
    files,
    list: async () =>
      (await all()).map((row) => ({
        id: row.id,
        version: row.version,
        flags: [...flagsOf(context, row.fields), ...(row.flags ?? [])],
      })),
    load: async (ids) => inOrder(ids, (await all()).map(({ id, fields }) => ({ id, fields }))),
  };
}
