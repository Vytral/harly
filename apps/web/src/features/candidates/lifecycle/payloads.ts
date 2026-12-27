import "server-only";

import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

import { db } from "@harly/db";

import type { CandidateRef, PayloadMatches, PayloadSource } from "./contract";

const UUID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** A quoted JSON string with an at sign. */
const QUOTED_ADDRESS_PATTERN = `"[^"\\\\]*@[^"\\\\]*"`;

const text = (columns: readonly AnyPgColumn[]) =>
  sql`concat_ws(' ', ${sql.join(
    columns.map((column) => sql`${column}::text`),
    sql`, `,
  )})`;

export type PayloadTarget = CandidateRef & {
  relatedIds: readonly string[];
  addresses: readonly string[];
};

/**
 * One pass over each table for a whole batch of candidates: every id or address
 * a row holds is looked up among theirs. A pass reads the whole table, so it
 * runs once per batch and outside the transactions that hold locks.
 */
export async function findPayloadMatches(
  sources: readonly PayloadSource[],
  targets: readonly PayloadTarget[],
): Promise<Map<string, PayloadMatches>> {
  // The database's clock, with a margin for rows stamped by the application's.
  const [clock] = (await db.execute(
    sql`select (now() - interval '1 minute')::text as "at"`,
  )) as unknown as Array<{ at: string }>;
  const searchedAt = new Date(clock!.at);
  const found = new Map<string, PayloadMatches>();
  const idOwners = new Map<string, string[]>();
  const addressOwners = new Map<string, string[]>();
  const own = (owners: Map<string, string[]>, key: string, candidateId: string) =>
    owners.set(key, [...(owners.get(key) ?? []), candidateId]);
  for (const target of targets) {
    found.set(target.candidateId, {
      searchedAt,
      rows: Object.fromEntries(sources.map((source) => [source.name, []])),
    });
    for (const id of target.relatedIds) own(idOwners, id, target.candidateId);
    for (const address of target.addresses) {
      own(addressOwners, JSON.stringify(address), target.candidateId);
    }
  }
  if (idOwners.size === 0) return found;
  const workspaces = [...new Set(targets.map((target) => target.workspaceId))].join(",");

  const search = async (source: PayloadSource, expression: SQL, pattern: string, wanted: Map<string, string[]>) => {
    const values = sql.join([...wanted.keys()].map((key) => sql`${key}`), sql`, `);
    const rows = (await db.execute(sql`
      select distinct ${source.table.id} as "row", match.value[1] as "ref"
      from ${source.table.id.table}, lateral regexp_matches(${expression}, ${pattern}, 'g') as match(value)
      where ${source.table.workspaceId} = any(string_to_array(${workspaces}, ','))
        and match.value[1] in (${values})
    `)) as unknown as Array<{ row: string; ref: string }>;
    for (const { row, ref } of rows) {
      for (const candidateId of wanted.get(ref) ?? []) {
        const list = found.get(candidateId)!.rows[source.name]!;
        if (!list.includes(String(row))) list.push(String(row));
      }
    }
  };

  for (const source of sources) {
    await search(source, text(source.columns), `(${UUID_PATTERN})`, idOwners);
    if (source.addresses && addressOwners.size > 0) {
      await search(source, sql`lower(${text(source.columns)})`, `(${QUOTED_ADDRESS_PATTERN})`, addressOwners);
    }
  }
  return found;
}

/**
 * The rows found before the transaction, checked again under it, and any
 * written since the search.
 */
export function mentionsCandidate(
  ref: CandidateRef & PayloadTarget,
  matches: PayloadMatches,
): (source: PayloadSource) => SQL {
  const pattern = ref.relatedIds.join("|");
  return (source) => {
    const ids = matches.rows[source.name] ?? [];
    const about = or(
      sql`${text(source.columns)} ~ ${pattern}`,
      // Quoted, so "ann@x.test" never matches "joann@x.test".
      ...(source.addresses ? ref.addresses : []).map(
        (address) => sql`position(${JSON.stringify(address)} in lower(${text(source.columns)})) > 0`,
      ),
    )!;
    return and(
      eq(source.table.workspaceId, ref.workspaceId),
      or(
        ids.length > 0 ? inArray(source.table.id, ids) : undefined,
        sql`${source.table.updatedAt} >= ${matches.searchedAt.toISOString()}`,
      ),
      about,
    )!;
  };
}
