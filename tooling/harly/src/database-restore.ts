/**
 * Replacing the database of a running installation with a backup's dump.
 *
 * `pg_restore --clean` only drops what the dump contains. Restoring a backup
 * taken before newer migrations therefore leaves the newer tables, types and
 * constraints in place; they block the drops, the old rows never load, and the
 * next migration fails on objects that already exist. So the application's
 * schemas are emptied first.
 *
 * Everything happens in one transaction: either the whole dump is loaded and
 * committed, or PostgreSQL keeps the database exactly as it was. The current
 * schemas are renamed rather than dropped inside that transaction, because
 * dropping and recreating every Harly object together needs more locks than
 * PostgreSQL's default lock table holds. The renamed copies are dropped after
 * the commit.
 */

/** Where the dump is copied inside the postgres container. */
export const CONTAINER_DUMP = "/tmp/harly-restore.dump";

/** Printed by psql only after COMMIT has succeeded. */
export const RESTORE_COMMITTED = "harly-restore-committed";

/** Schemas Harly's migrations write to; always replaced, even if the dump lacks them. */
const APP_SCHEMAS = ["public", "drizzle"];

const REPLACED_PREFIX = "harly_replaced_";

export type DumpContents = { schemas: string[]; extensions: string[] };

/** Reads the schemas and extensions a dump creates from `pg_restore --list`. */
export function parseDumpList(list: string): DumpContents {
  const schemas: string[] = [];
  const extensions: string[] = [];
  for (const line of list.split("\n")) {
    // "7; 2615 20925 SCHEMA - drizzle harly": the owner comes last.
    const schema = line.match(/^\d+; 2615 \d+ SCHEMA - (.+) \S+\s*$/);
    if (schema) schemas.push(schema[1]!);
    // "2; 3079 24804 EXTENSION - pg_trgm ": extensions have no owner.
    const extension = line.match(/^\d+; 3079 \d+ EXTENSION - (\S+)\s*$/);
    if (extension) extensions.push(extension[1]!);
  }
  return { schemas, extensions };
}

const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** Drops schemas a restore has replaced, including any an interrupted one left. */
export function dropReplacedSchemasSql(): string {
  return [
    "SET client_min_messages = warning;",
    "SET lock_timeout = '60s';",
    `SELECT format('DROP SCHEMA %I CASCADE', nspname) FROM pg_namespace WHERE starts_with(nspname, ${literal(REPLACED_PREFIX)}) \\gexec`,
  ].join("\n");
}

/** SQL that runs ahead of the dump and leaves the transaction open for it. */
export function emptySchemasSql(contents: DumpContents): string {
  const schemas = [...new Set([...APP_SCHEMAS, ...contents.schemas])]
    .filter((name) => !name.startsWith(REPLACED_PREFIX))
    .map(literal)
    .join(", ");
  const extensions = contents.extensions.map((name) => ` OR e.extname = ${literal(name)}`).join("");
  return [
    // A leftover migration container or an idle client would hold locks.
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend';",
    dropReplacedSchemasSql(),
    "BEGIN;",
    // An extension keeps its name when its schema is renamed, so the dump could
    // not create it again. Only indexes and columns being replaced depend on it.
    `SELECT format('DROP EXTENSION IF EXISTS %I CASCADE', e.extname) FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE n.nspname IN (${schemas})${extensions} \\gexec`,
    `SELECT format('ALTER SCHEMA %I RENAME TO %I', nspname, ${literal(REPLACED_PREFIX)} || oid) FROM pg_namespace WHERE nspname IN (${schemas}) \\gexec`,
    // pg_dump never creates "public": it expects the one initdb made.
    "CREATE SCHEMA public AUTHORIZATION pg_database_owner;",
    "GRANT USAGE ON SCHEMA public TO PUBLIC;",
    "COMMENT ON SCHEMA public IS 'standard public schema';",
  ].join("\n");
}

/**
 * Runs inside the postgres container as `sh -c <script> harly-restore <user>
 * <database> <sql>`. COMMIT is only sent once pg_restore has emitted the whole
 * dump: if it stops early, psql reaches the end of its input with the
 * transaction open and PostgreSQL discards it. psql exits 0 in that case, so
 * success is the committed marker and never the exit code alone.
 *
 * `--clean --if-exists` stays for objects outside any schema (publications,
 * event triggers, large objects).
 */
export const RESTORE_SCRIPT = `{ printf '%s\\n' "$3"
pg_restore --clean --if-exists -f - ${CONTAINER_DUMP} &&
printf '%s\\n' 'COMMIT;' '\\echo ${RESTORE_COMMITTED}'
} | psql -X -q -o /dev/null -v ON_ERROR_STOP=1 -U "$1" -d "$2"`;

/**
 * The error lines of a failed run. DETAIL and CONTEXT lines are left out on
 * purpose: they quote row contents, and the updater forwards this output.
 */
export function databaseErrors(stderr: string): string {
  const lines = stderr.split("\n").map((line) => line.trim()).filter(Boolean);
  const errors = lines.filter((line) => /\b(error|fatal|panic)\b/i.test(line) && !/^(DETAIL|CONTEXT|HINT|LINE|STATEMENT)\b/.test(line));
  return errors.slice(0, 5).join("\n");
}
