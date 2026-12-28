// A database test that no CI job runs, or that every job skips, is how a broken
// one went unnoticed in 0.6.6. The run itself fails on a file that skips all
// its tests; this fails before that, without a database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { PARTS, SWITCHES, idleFiles, root, suite, testFiles } from "./integration-suite.mjs";

/** Database tests another step runs, with what that step says. */
const ELSEWHERE = {
  "packages/auth/src/setup.integration.test.ts":
    "RUN_SETUP_INTEGRATION=1 pnpm --filter @harly/auth exec vitest run src/setup.integration.test.ts",
};

/** Database tests CI cannot run. */
const NOT_IN_CI = {
  "packages/auth/src/saml-real.integration.test.ts": "needs a real SAML identity provider",
};

const ci = readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
const relative = (file) => path.relative(root, file).split(path.sep).join("/");
const tests = ["apps", "packages", "tooling"].flatMap((directory) => testFiles(path.join(root, directory)));
const inSuite = new Set(Object.values(suite()).flat().map((file) => `apps/web/${file}`));

/** The variables a test file reads that say it wants a database. */
const DATABASE = /process\.env\.([A-Z0-9_]*(?:INTEGRATION|TEST_DATABASE_URL)[A-Z0-9_]*)/g;
/** The same, and any `RUN_` switch, for a file already known to be a database test. */
const ANY = /process\.env\.(RUN_[A-Z0-9_]+|[A-Z0-9_]*(?:INTEGRATION|TEST_DATABASE_URL)[A-Z0-9_]*)/g;
const gates = (source, pattern) => [...source.matchAll(pattern)].map((match) => match[1]);

test("every database test is reached by a CI job", () => {
  const missed = tests
    .map(relative)
    .filter((file) => file.includes(".integration.test."))
    .filter((file) => !inSuite.has(file) && !(file in NOT_IN_CI) && !ci.includes(ELSEWHERE[file] ?? "\0"));
  assert.deepEqual(missed, [], "add these to tooling/scripts/integration-suite.mjs");
});

test("every switch a test of the suite waits for is on", () => {
  const known = new Set([...SWITCHES, "AUTOMATIONS_TEST_DATABASE_URL"]);
  const shared = readFileSync(path.join(root, "apps/web/src/test-support/pipeline-fixture.ts"), "utf8");
  const off = [...inSuite].flatMap((file) =>
    gates(readFileSync(path.join(root, file), "utf8") + shared, ANY)
      .filter((name) => !known.has(name))
      .map((name) => `${file}: ${name}`),
  );
  assert.deepEqual(off, [], "add the switch to SWITCHES, or its file will be skipped");
});

test("a test that waits for a database is in the suite, whatever its name", () => {
  const missed = tests
    .filter((file) => relative(file).startsWith("apps/web/"))
    .filter((file) => gates(readFileSync(file, "utf8"), DATABASE).length > 0)
    .map(relative)
    .filter((file) => !inSuite.has(file));
  assert.deepEqual(missed, []);
});

test("the workflow runs every part and its required check waits for them", () => {
  const parts = (values) => `part: [${Array.from({ length: values }, (_, i) => i + 1).join(", ")}]`;
  const job = (id) => ci.split(new RegExp(`^  ${id}:\\n`, "m"))[1]?.split(/^ {2}(?=[a-z#])/m)[0] ?? "";
  for (const [id, group] of [["integration-part", "rest"], ["integration-secrecy", "secrecy"]]) {
    assert.ok(job(id).includes(parts(PARTS[group])), `${id} must run parts 1 to ${PARTS[group]}`);
    assert.ok(job(id).includes(`integration-suite.mjs ${group} \${{ matrix.part }}/${PARTS[group]}`), id);
  }
  for (const [id, needs] of [
    ["integration", ["integration-part", "integration-secrecy"]],
    ["hiring-e2e", ["hiring-e2e-part"]],
  ]) {
    assert.match(job(id), /^ {4}if: always\(\)$/m, id);
    for (const need of needs) assert.ok(job(id).includes(`test "\${{ needs.${need}.result }}" = success`), `${id}: ${need}`);
  }
});

test("a file whose tests were all skipped counts as not run", () => {
  const file = (name, ...statuses) => ({ name, assertionResults: statuses.map((status) => ({ status })) });
  const testResults = [file("ran", "skipped", "passed"), file("skipped", "skipped", "pending"), file("empty")];
  assert.deepEqual(idleFiles({ testResults }), ["skipped", "empty"]);
});
