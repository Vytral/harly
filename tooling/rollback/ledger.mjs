/**
 * Every table, column and enum value added since 0.6.4 must say what happens to
 * it on the way back. `node tooling/rollback/ledger.mjs` lists what the
 * migrations added; the test fails on anything ledger.json does not name.
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** First migration after 0.6.4. */
const FIRST = 170;

export function addedSinceBaseline() {
  const directory = fileURLToPath(new URL("../../packages/db/migrations/", import.meta.url));
  const added = new Set();
  for (const file of readdirSync(directory).filter((f) => f.endsWith(".sql") && Number(f.slice(0, 4)) >= FIRST)) {
    const sql = readFileSync(directory + file, "utf8");
    for (const [, table] of sql.matchAll(/CREATE TABLE "(\w+)"/g)) added.add(table);
    for (const [, table, column] of sql.matchAll(/ALTER TABLE "(\w+)" ADD COLUMN "(\w+)"/g)) added.add(`${table}.${column}`);
    for (const [, type, value] of sql.matchAll(/ALTER TYPE (?:"public"\.)?"(\w+)" ADD VALUE '(\w+)'/g)) added.add(`${type}:${value}`);
  }
  return [...added].sort();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(addedSinceBaseline().join("\n"));
