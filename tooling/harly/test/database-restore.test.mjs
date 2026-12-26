import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

// database-restore.ts is bundled into dist/index.js and not exported
// separately, so compile just that module to a temp file.
const packageRoot = path.resolve(import.meta.dirname, "..");
const cli = path.join(packageRoot, "dist", "index.js");
const temp = await mkdtemp(path.join(os.tmpdir(), "harly-database-restore-test-"));
const bundle = path.join(temp, "database-restore.mjs");
const build = spawnSync(
  "npx",
  [
    "esbuild",
    path.join(packageRoot, "src", "database-restore.ts"),
    "--bundle",
    "--platform=node",
    "--format=esm",
    "--target=node20",
    `--outfile=${bundle}`,
  ],
  { cwd: packageRoot, encoding: "utf8" },
);
assert.equal(build.status, 0, build.stderr);
const { databaseErrors, emptySchemasSql, parseDumpList } = await import(bundle);
test.after(() => rm(temp, { recursive: true, force: true }));

const dumpList = `;
; Archive created at 2026-12-01 00:00:00 UTC
;
7; 2615 20925 SCHEMA - drizzle harly
9; 2615 30000 SCHEMA - o'brien reports harly
2; 3079 24804 EXTENSION - pg_trgm 
5886; 0 0 COMMENT - EXTENSION pg_trgm 
1259; 1247 25001 TYPE public job_status harly
`;

test("the dump's own schemas and extensions are read from its table of contents", () => {
  assert.deepEqual(parseDumpList(dumpList), {
    schemas: ["drizzle", "o'brien reports"],
    extensions: ["pg_trgm"],
  });
});

test("both application schemas are emptied inside the transaction, whatever the dump lists", () => {
  const sql = emptySchemasSql({ schemas: ["o'brien reports", "harly_replaced_1"], extensions: [] });
  const [before, inside] = sql.split("\nBEGIN;\n");
  assert.ok(inside, "a transaction is opened");
  assert.doesNotMatch(before, /RENAME|'public'/);
  assert.match(inside, /ALTER SCHEMA %I RENAME.*IN \('public', 'drizzle', 'o''brien reports'\)/);
  assert.match(inside, /CREATE SCHEMA public/);
  // Only pg_restore finishing may commit.
  assert.doesNotMatch(sql, /COMMIT/);
});

test("reported database errors never quote row contents", () => {
  const errors = databaseErrors(
    'psql:<stdin>:9: ERROR:  duplicate key value violates unique constraint "user_pkey"\n' +
      "DETAIL:  Key (email)=(error@harly-e2e.test) already exists.\nCONTEXT:  COPY user, line 1: error\n",
  );
  assert.match(errors, /duplicate key/);
  assert.doesNotMatch(errors, /harly-e2e|COPY/);
});

/** Runs `harly restore` against a fake Docker whose behavior `cases` overrides. */
async function restoreWithDocker(cases) {
  const root = await mkdtemp(path.join(os.tmpdir(), "harly-restore-contract-"));
  const install = path.join(root, "install");
  const backups = path.join(install, "backups");
  const content = path.join(root, "content");
  const bin = path.join(root, "bin");
  const calls = path.join(root, "calls");
  await Promise.all([mkdir(backups, { recursive: true }), mkdir(content), mkdir(bin)]);
  await writeFile(path.join(install, "harly.config.json"), JSON.stringify({ storage: "s3" }));
  await writeFile(path.join(install, ".env"), "POSTGRES_USER=harly\nPOSTGRES_DB=harly\n");
  await writeFile(path.join(content, "database.dump"), "dump");
  await writeFile(
    path.join(content, "manifest.json"),
    JSON.stringify({ files: { "database.dump": createHash("sha256").update("dump").digest("hex") } }),
  );
  // The oldest of a full set of automatic archives is the one being restored.
  const archive = path.join(backups, "harly-auto-0.tar.gz");
  assert.equal(spawnSync("tar", ["-czf", archive, "-C", content, "."]).status, 0);
  await utimes(archive, 1_000, 1_000);
  for (let index = 1; index < 5; index += 1) {
    const file = path.join(backups, `harly-auto-${index}.tar.gz`);
    await writeFile(file, "x");
    await utimes(file, 1_000 + index, 1_000 + index);
  }
  await writeFile(calls, "");
  await writeFile(
    path.join(bin, "docker"),
    `#!/bin/sh
printf '%s\\n' "$(printf '%s' "$*" | tr '\\n' ' ')" >> "${calls}"
case "$*" in
${cases}
*harly-restore-committed*) echo harly-restore-committed;;
*"pg_dump -U"*) printf current;;
esac
exit 0
`,
  );
  await chmod(path.join(bin, "docker"), 0o755);
  try {
    const result = spawnSync(process.execPath, [cli, "restore", archive, install, "--force"], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    return {
      result,
      output: `${result.stdout}${result.stderr}`,
      calls: (await readFile(calls, "utf8")).split("\n").filter(Boolean),
      archives: await readdir(backups),
      archiveKept: await stat(archive).then(() => true, () => false),
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("a dump PostgreSQL cannot read is refused before anything is stopped or backed up", async () => {
  for (const command of ['*"pg_restore --list"*', '*"pg_restore -f /dev/null"*']) {
    const { result, output, calls, archives } = await restoreWithDocker(
      `${command}) echo "pg_restore: error: could not read from input file" >&2; exit 1;;`,
    );
    assert.equal(result.status, 1);
    assert.match(output, /could not read the database dump.*Nothing was changed/);
    assert.match(output, /could not read from input file/);
    assert.equal(calls.some((line) => /compose stop|pg_dump|psql/.test(line)), false, calls.join("\n"));
    assert.equal(archives.length, 5);
  }
});

test("the safety backup is written before the schemas are emptied", async () => {
  const { calls } = await restoreWithDocker("");
  const at = (pattern) => calls.findIndex((line) => pattern.test(line));
  assert.ok(at(/pg_restore -f \/dev\/null/) < at(/pg_dump -U/), calls.join("\n"));
  assert.ok(at(/pg_dump -U/) < at(/ALTER SCHEMA/), calls.join("\n"));
  assert.ok(at(/ALTER SCHEMA/) < at(/run --rm migrate/), calls.join("\n"));
});

test("a restore that never committed is a failure even when psql exits 0", async () => {
  for (const outcome of ["exit 0", "exit 3"]) {
    const { result, output, calls, archives, archiveKept } = await restoreWithDocker(
      `*harly-restore-committed*) printf 'ERROR:  role "gone" does not exist\\nDETAIL:  private-row\\n' >&2; ${outcome};;`,
    );
    assert.equal(result.status, 1, output);
    assert.match(output, /restore failed and was rolled back/);
    assert.match(output, /role "gone" does not exist/);
    assert.doesNotMatch(output, /private-row|Restore complete/);
    assert.match(output, /safety backup of the current data is at .*harly-auto-.*\.tar\.gz/);
    assert.equal(calls.some((line) => /run --rm/.test(line)), false, "uploads and migrations must not run");
    assert.match(calls.join("\n"), /up -d app scheduler/);
    // Neither the archive being restored nor any other copy is trimmed yet.
    assert.equal(archiveKept, true);
    assert.equal(archives.length, 6);
  }
});

test("a failure after the database was replaced says so and how to go back", async () => {
  const { result, output } = await restoreWithDocker(
    '*"run --rm migrate"*) echo "Database migration failed." >&2; exit 1;;',
  );
  assert.equal(result.status, 1, output);
  assert.match(output, /did not finish: the database was replaced/);
  assert.match(output, /Database migration failed/);
  assert.match(output, /return to the previous data with `harly restore .*harly-auto-.*--force`/);
  assert.doesNotMatch(output, /Restore complete/);
});
