import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { rootCertificates } from "node:tls";

const source = new URL("../../deploy/cloudflare-managed/supervisor.mjs", import.meta.url);
const fixture = `
import { readFileSync, statSync } from "node:fs";
const role = process.argv[2];
process.on("SIGTERM", () => {
  console.log(role + ":terminated");
  process.exit(0);
});
console.log(role + ":started:" + (process.env.HARLY_INTERNAL_URL ?? ""));
if (process.env.FIXTURE_MODE === "verify-ca") {
  const path = process.env.NODE_EXTRA_CA_CERTS;
  const ca = readFileSync(path, "utf8");
  if (statSync(path).mode % 0o1000 !== 0o600 || process.env.HARLY_POSTGRES_CA_PEM ||
      !ca.includes("BEGIN CERTIFICATE")) process.exit(18);
  console.log(role + ":ca:" + path);
}
if (role === "migrate" && process.env.FIXTURE_MODE !== "migrate-hang") {
  console.log("migrate:finished");
  process.exit(process.env.FIXTURE_MODE === "migrate-fail" ? 17 : 0);
}
if (role === "scheduler" && process.env.FIXTURE_MODE === "scheduler-fail") {
  setTimeout(() => process.exit(0), 300);
}
setInterval(() => {}, 1000);
`;

async function launch(t, mode, { storage = "s3", certificate = "" } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "harly-cloudflare-runtime-"));
  const wrapper = join(directory, "supervisor.mjs");
  await copyFile(source, wrapper);
  await writeFile(join(directory, "runtime.mjs"), fixture);
  const child = spawn(process.execPath, [wrapper], {
    env: {
      ...process.env,
      STORAGE_PROVIDER: storage,
      HARLY_POSTGRES_CA_PEM: certificate,
      HARLY_INTERNAL_URL: "https://should-be-overridden.invalid",
      PORT: "3000",
      FIXTURE_MODE: mode,
    },
  });
  const exited = once(child, "close");
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  t.after(async () => {
    child.kill("SIGTERM");
    await exited;
    await rm(directory, { force: true, recursive: true });
  });
  return {
    child,
    exited,
    output: () => output,
    async waitFor(pattern) {
      const deadline = Date.now() + 5_000;
      while (!pattern.test(output)) {
        assert(Date.now() < deadline, output);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
  };
}

test("starts both roles after migration with loopback and stops them on SIGTERM", async (t) => {
  const run = await launch(t, "normal");
  await run.waitFor(/^serve:started:http:\/\/127\.0\.0\.1:3000$/m);
  await run.waitFor(/^scheduler:started:http:\/\/127\.0\.0\.1:3000$/m);
  const log = run.output();
  assert(log.indexOf("migrate:finished") < log.indexOf("serve:started"));
  assert(log.indexOf("migrate:finished") < log.indexOf("scheduler:started"));
  run.child.kill("SIGTERM");
  assert.deepEqual(await run.exited, [0, null]);
  assert.match(run.output(), /serve:terminated/);
  assert.match(run.output(), /scheduler:terminated/);
});

test("exits on migration failure before serving", async (t) => {
  const run = await launch(t, "migrate-fail");
  assert.deepEqual(await run.exited, [17, null]);
  assert.match(run.output(), /runtime\.migration_failed/);
  assert.doesNotMatch(run.output(), /(?:serve|scheduler):started/);
});

test("stops a migration on shutdown and skips serving", async (t) => {
  const run = await launch(t, "migrate-hang");
  await run.waitFor(/migrate:started/);
  run.child.kill("SIGTERM");
  assert.deepEqual(await run.exited, [0, null]);
  assert.match(run.output(), /migrate:terminated/);
  assert.doesNotMatch(run.output(), /(?:serve|scheduler):started/);
});

test("stops serving and fails even when the scheduler unexpectedly exits zero", async (t) => {
  const run = await launch(t, "scheduler-fail");
  assert.deepEqual(await run.exited, [1, null]);
  assert.match(run.output(), /runtime\.role_exited/);
  assert.match(run.output(), /serve:terminated/);
});

test("rejects local storage before migration", async (t) => {
  const run = await launch(t, "normal", { storage: "local" });
  assert.deepEqual(await run.exited, [1, null]);
  assert.match(run.output(), /STORAGE_PROVIDER must be s3/);
  assert.doesNotMatch(run.output(), /migrate:started/);
});


test("passes a single temporary CA file to every role and removes it on exit", async (t) => {
  const run = await launch(t, "verify-ca", { certificate: rootCertificates[0] });
  await run.waitFor(/^serve:ca:/m);
  await run.waitFor(/^scheduler:ca:/m);
  const paths = [...run.output().matchAll(/^(?:migrate|serve|scheduler):ca:(.+)$/gm)]
    .map(([, path]) => path);
  assert.equal(paths.length, 3);
  assert.equal(new Set(paths).size, 1);
  await access(paths[0]);
  run.child.kill("SIGTERM");
  assert.deepEqual(await run.exited, [0, null]);
  await assert.rejects(access(paths[0]), { code: "ENOENT" });
});

test("rejects an invalid CA before migration without logging the value", async (t) => {
  const certificate = "fixture-invalid-certificate-content";
  const run = await launch(t, "normal", { certificate });
  await run.waitFor(/runtime.configuration_invalid/);
  assert.deepEqual(await run.exited, [1, null]);
  assert.match(run.output(), /Unable to load HARLY_POSTGRES_CA_PEM/);
  assert(!run.output().includes(certificate));
  assert.doesNotMatch(run.output(), /migrate:started/);
});
