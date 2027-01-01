// The database tests of apps/web as CI runs them: which files, with which
// switches, in how many parts. integration-suite.test.mjs keeps it complete.
//
//   node tooling/scripts/integration-suite.mjs rest 1/2
//   node tooling/scripts/integration-suite.mjs secrecy 1/2
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const web = path.join(root, "apps/web");

/** Every switch a database test waits for before it runs. */
export const SWITCHES = [
  "PORTAL_AUTH_INTEGRATION",
  "RUN_CANDIDATE_DELETION_INTEGRATION",
  "RUN_DIRECTORY_LOAD_INTEGRATION",
  "RUN_EVALUATION_PERSISTENCE_INTEGRATION",
  "RUN_EVALUATION_SCALE",
  "RUN_JOB_CREATE_INTEGRATION",
  "RUN_MAILBOX_INTEGRATION",
  "RUN_MCP_OAUTH_INTEGRATION",
  "RUN_PIPELINE_LOAD_INTEGRATION",
  "RUN_PIPELINE_STAGE_INTEGRATION",
  "RUN_RATE_LIMIT_INTEGRATION",
  "RUN_RBAC_INTEGRATION",
];

/** Database tests that are not named `.integration.test.*`. */
const ALSO = ["src/features/automations/definition/cas-conflict.test.ts"];

/** One file that alone takes as long as a part of the rest, so it has parts of its own. */
export const SECRECY = "src/test-support/secrecy/secrecy.integration.test.tsx";

export const PARTS = { rest: 2, secrecy: 2 };

export function testFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) return [];
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return testFiles(file);
    return /\.test\.(ts|tsx|mts)$/.test(entry.name) ? [file] : [];
  });
}

/** The files of each group, relative to apps/web. */
export function suite() {
  const integration = testFiles(path.join(web, "src"))
    .map((file) => path.relative(web, file).split(path.sep).join("/"))
    .filter((file) => file.includes(".integration.test."));
  return { rest: [...integration.filter((file) => file !== SECRECY), ...ALSO].sort(), secrecy: [SECRECY] };
}

/** The files of a vitest JSON report in which not one test ran. */
export function idleFiles({ testResults }) {
  return testResults
    .filter((file) => !file.assertionResults.some((test) => test.status === "passed" || test.status === "failed"))
    .map((file) => file.name);
}

function run(group, part) {
  const [index, total] = (part ?? "").split("/").map(Number);
  if (!(group in PARTS) || total !== PARTS[group] || !(index >= 1 && index <= total)) {
    throw new Error(`Usage: integration-suite.mjs rest <1-${PARTS.rest}>/${PARTS.rest} | secrecy <1-${PARTS.secrecy}>/${PARTS.secrecy}`);
  }
  const database = process.env.DATABASE_URL;
  const report = path.join(mkdtempSync(path.join(tmpdir(), "harly-integration-")), "report.json");
  const env = {
    ...process.env,
    // The automation tests refuse any database but one named for them.
    AUTOMATIONS_TEST_DATABASE_URL: database,
    // Files that run together must not share scheduled jobs (test-support/worker-databases.ts).
    HARLY_TEST_DATABASE_PER_WORKER: "1",
    ...Object.fromEntries(SWITCHES.map((name) => [name, "1"])),
    ...(group === "secrecy" ? { SECRECY_SHARD: part } : {}),
  };
  const result = spawnSync(
    "pnpm",
    [
      "exec", "vitest", "run",
      ...(group === "rest" ? [`--shard=${part}`] : []),
      "--reporter=default", "--reporter=json", `--outputFile.json=${report}`,
      ...suite()[group],
    ],
    { cwd: web, env, stdio: "inherit" },
  );
  if (result.status !== 0) process.exit(result.status ?? 1);

  // A file that skips everything passes, and has tested nothing.
  const results = JSON.parse(readFileSync(report, "utf8"));
  const { testResults } = results;
  const idle = idleFiles(results);
  console.log(`${testResults.length} files ran in part ${part} of ${group}.`);
  if (testResults.length === 0 || idle.length > 0) {
    console.error(`::error::Every test was skipped in:\n${idle.join("\n")}`);
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) run(process.argv[2], process.argv[3]);
