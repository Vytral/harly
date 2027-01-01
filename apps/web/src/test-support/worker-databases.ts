import type { TestProject } from "vitest/node";

/**
 * One copy of the migrated database per vitest worker, for the database tests
 * (tooling/scripts/integration-suite.mjs turns it on). Test files run at the
 * same time, and the product's scheduled jobs work on the whole database: in a
 * shared one, the job a file calls also takes the runs, emails and events of
 * the others. `worker-database.ts` points each worker at its copy.
 */
const nameOf = (url: string) => new URL(url).pathname.slice(1);

export default async function setup(project: TestProject) {
  const url = process.env.DATABASE_URL;
  if (process.env.HARLY_TEST_DATABASE_PER_WORKER !== "1" || !url) return;
  const { createDatabaseClient } = await import("@harly/db");
  const maintenance = new URL(url);
  maintenance.pathname = "/postgres";
  const { sql } = createDatabaseClient(maintenance.toString());
  const template = nameOf(url);
  const copies = Array.from({ length: project.vitest.config.maxWorkers }, (_, index) => `${template}_w${index + 1}`);
  // Left by a run that was cut short.
  const left = new Set((await sql`select datname from pg_database`).map((row) => row.datname));
  for (const copy of copies) {
    if (left.has(copy)) await sql.unsafe(`drop database "${copy}" with (force)`);
    await sql.unsafe(`create database "${copy}" template "${template}"`);
  }
  return async () => {
    for (const copy of copies) await sql.unsafe(`drop database if exists "${copy}" with (force)`);
    await sql.end();
  };
}
