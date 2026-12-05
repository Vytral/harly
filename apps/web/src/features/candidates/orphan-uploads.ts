import "server-only";

import { sql } from "drizzle-orm";

import { db } from "@harly/db";
import { storage } from "@/lib/storage";
import { getServerLogger } from "@/lib/logger";

const log = getServerLogger().child({ component: "orphan-uploads" });

/** An anonymous upload is only a deletion candidate after this long. */
export const ORPHAN_UPLOAD_MIN_AGE_MS = 24 * 60 * 60 * 1000;
/** Upper bound of objects deleted per workspace per run. */
export const ORPHAN_UPLOAD_MAX_DELETES = 500;
/** UUID tokens checked per database scan. */
const SCAN_BATCH = 100;

const UPLOAD_UUID = /\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//i;

export type OrphanUploadPurge = {
  /** Why nothing was deleted, when that is the case. */
  skipped: string | null;
  considered: number;
  deleted: string[];
  /** Keys that were old and unreferenced in the known tables but found elsewhere. */
  stillReferenced: number;
  failed: number;
};

export function uploadTokenFromKey(key: string): string | null {
  return UPLOAD_UUID.exec(key)?.[1]?.toLowerCase() ?? null;
}

/**
 * The subset of `tokens` that appears anywhere in the database: every
 * text/varchar/json/jsonb/array column of every table in the `public` schema is
 * scanned, so a reference from a table we did not think of (job descriptions,
 * career-page content, snapshots, activity metadata, webhooks...) keeps the
 * object alive. Any failure throws; the caller must then delete nothing.
 */
export async function findReferencedUploadTokens(
  tokens: string[],
): Promise<Set<string>> {
  const found = new Set<string>();
  if (tokens.length === 0) return found;

  const columns = (await db.execute(sql`
    select c.table_name as "table", c.column_name as "column"
    from information_schema.columns c
    join information_schema.tables t
      on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = 'public'
      and t.table_type = 'BASE TABLE'
      and (
        c.data_type in ('text', 'character varying', 'json', 'jsonb')
        or (c.data_type = 'ARRAY' and c.udt_name in ('_text', '_varchar', '_jsonb'))
      )
  `)) as unknown as Array<{ table: string; column: string }>;

  for (let i = 0; i < tokens.length; i += SCAN_BATCH) {
    const pattern = `(${tokens.slice(i, i + SCAN_BATCH).join("|")})`;
    for (const { table, column } of columns) {
      const rows = (await db.execute(sql`
        select distinct lower((regexp_matches(${sql.identifier(column)}::text, ${pattern}, 'gi'))[1]) as token
        from ${sql.identifier("public")}.${sql.identifier(table)}
        where ${sql.identifier(column)}::text ~* ${pattern}
      `)) as unknown as Array<{ token: string }>;
      for (const row of rows) found.add(row.token);
    }
  }
  return found;
}

/**
 * Delete anonymous resume/image uploads that no row references. Public presign
 * endpoints hand out upload URLs to anyone, so abandoned or hostile uploads
 * would otherwise accumulate forever.
 *
 * Conservative by construction: only keys under the workspace's `resumes/` and
 * `images/` prefixes, older than 24 hours (by object modification time; an
 * unknown age is "too new"), not referenced by the caller's known-reference set
 * AND not found in any column of any table. Any error aborts without deleting.
 */
export async function purgeOrphanAnonymousUploads(input: {
  workspaceId: string;
  /** Keys already known to be unreferenced by the typed reference tables. */
  orphanKeys: string[];
  now?: Date;
  minAgeMs?: number;
  maxDeletes?: number;
}): Promise<OrphanUploadPurge> {
  const result: OrphanUploadPurge = {
    skipped: null,
    considered: 0,
    deleted: [],
    stillReferenced: 0,
    failed: 0,
  };
  if (!storage.listWithMetadata) {
    result.skipped = "storage adapter cannot report object age";
    return result;
  }

  const prefix = `workspaces/${input.workspaceId}/`;
  const wanted = new Set(
    input.orphanKeys.filter(
      (key) =>
        key.startsWith(`${prefix}resumes/`) || key.startsWith(`${prefix}images/`),
    ),
  );
  if (wanted.size === 0) return result;

  const now = (input.now ?? new Date()).getTime();
  const minAge = input.minAgeMs ?? ORPHAN_UPLOAD_MIN_AGE_MS;
  const eligible: Array<{ key: string; token: string }> = [];
  try {
    for (const kind of ["resumes", "images"]) {
      const objects = await storage.listWithMetadata(`${prefix}${kind}/`);
      for (const object of objects) {
        if (!wanted.has(object.key)) continue;
        if (!object.lastModified || now - object.lastModified.getTime() < minAge) {
          continue;
        }
        const token = uploadTokenFromKey(object.key);
        if (token) eligible.push({ key: object.key, token });
      }
    }
  } catch (error) {
    log.error({ err: error, workspaceId: input.workspaceId }, "orphan upload listing failed");
    result.skipped = "listing failed";
    return result;
  }
  result.considered = eligible.length;
  if (eligible.length === 0) return result;

  let referenced: Set<string>;
  try {
    referenced = await findReferencedUploadTokens([
      ...new Set(eligible.map((item) => item.token)),
    ]);
  } catch (error) {
    log.error({ err: error, workspaceId: input.workspaceId }, "orphan upload reference scan failed; deleting nothing");
    result.skipped = "reference scan failed";
    return result;
  }

  const limit = input.maxDeletes ?? ORPHAN_UPLOAD_MAX_DELETES;
  for (const { key, token } of eligible) {
    if (referenced.has(token)) {
      result.stillReferenced += 1;
      continue;
    }
    if (result.deleted.length >= limit) break;
    try {
      await storage.delete(key);
      result.deleted.push(key);
    } catch (error) {
      result.failed += 1;
      log.warn({ err: error, key }, "could not delete orphan upload");
    }
  }
  return result;
}
