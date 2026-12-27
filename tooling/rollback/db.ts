/** Small database helpers for run.sh, so the harness needs no psql. */
import { readFileSync, writeFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

const [command, ...args] = process.argv.slice(2);

async function main() {
  if (command === "create" || command === "drop") {
    const [server, name] = args as [string, string];
    const admin = postgres(`${server}/postgres`, { max: 1, onnotice: () => {} });
    await admin.unsafe(`drop database if exists "${name}" with (force)`);
    if (command === "create") await admin.unsafe(`create database "${name}"`);
    await admin.end();
    return;
  }
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  // The web app and `migrate` hand the downgrade a client Drizzle has wrapped,
  // which changes how it serialises; the runtime's `downgrade` command does not.
  // `check` runs bare and everything else wrapped, so both are exercised.
  if (command === "upgrade" || (command === "downgrade" && args[0] !== "check")) drizzle(sql);
  if (command === "file") {
    await sql.begin((tx) => tx.unsafe(readFileSync(args[0]!, "utf8")));
  } else if (command === "snapshot") {
    const tables = await sql<{ name: string }[]>`
      select tablename as name from pg_tables where schemaname = 'public' order by 1`;
    const snapshot: Record<string, string[]> = {};
    for (const { name } of tables) {
      const rows = await sql.unsafe(`select to_jsonb(t)::text as row from "${name}" t order by 1`);
      snapshot[name] = rows.map((r) => r.row as string);
    }
    writeFileSync(args[0]!, JSON.stringify(snapshot));
  } else if (command === "downgrade") {
    const { downgrade } = await import("../../packages/db/src/downgrade");
    console.log(JSON.stringify(await downgrade(sql, args[0] as "check" | "prepare" | "restore")));
  } else if (command === "upgrade") {
    // What the runtime's `migrate` does after the migrations.
    const { olderReleaseHasRun, restoreDowngrade } = await import("../../packages/db/src/downgrade");
    console.log(JSON.stringify((await olderReleaseHasRun(sql)) ? await restoreDowngrade(sql) : { state: "kept" }));
  } else if (command === "vocabulary") {
    const { OLD_VOCABULARY } = await import("../../packages/db/src/downgrade");
    writeFileSync(args[0]!, JSON.stringify(OLD_VOCABULARY));
  } else {
    throw new Error(`unknown command ${command}`);
  }
  await sql.end();
}

void main();
