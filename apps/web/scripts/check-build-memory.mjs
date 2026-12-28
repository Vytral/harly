// `next build` in the image has a fixed heap (Dockerfile). This runs the same
// build and fails before a change leaves too little of it, instead of an image
// build running out of memory after the merge.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The image's `--max-old-space-size`; `tooling/scripts/build-memory.test.mjs` keeps them equal. */
const IMAGE_LIMIT_MB = 4096;
const WARN_BELOW_MB = 1024;
const FAIL_BELOW_MB = 512;

const probe = fileURLToPath(new URL("./build-heap-probe.cjs", import.meta.url));
const report = path.join(tmpdir(), `harly-build-heap-${process.pid}.jsonl`);
rmSync(report, { force: true });

const build = spawnSync("pnpm", ["run", "build"], {
  cwd: fileURLToPath(new URL("..", import.meta.url)),
  stdio: "inherit",
  env: {
    ...process.env,
    HARLY_BUILD_HEAP_REPORT: report,
    NODE_OPTIONS: `--max-old-space-size=${IMAGE_LIMIT_MB} --require ${JSON.stringify(probe)}`,
  },
});
if (build.status !== 0) process.exit(build.status ?? 1);

const peaks = new Map();
for (const line of existsSync(report) ? readFileSync(report, "utf8").split("\n").filter(Boolean) : []) {
  const { pid, process: name, peak } = JSON.parse(line);
  if (peak >= (peaks.get(pid)?.peak ?? 0)) peaks.set(pid, { name, peak: Math.round(peak / 1048576) });
}
rmSync(report, { force: true });
const fullest = [...peaks.values()].sort((a, b) => b.peak - a.peak);
for (const { name, peak } of fullest.slice(0, 4)) console.log(`  ${peak} MB  ${name}`);
// The type check is reported only: `pnpm typecheck` holds it to its own budget.
const peak = fullest.find(({ name }) => !name.startsWith("tsc"))?.peak ?? 0;
const room = IMAGE_LIMIT_MB - peak;
const summary = `Compile heap: ${peak} MB of ${IMAGE_LIMIT_MB} MB at its fullest, ${room} MB to spare.`;

if (peak === 0 || room < FAIL_BELOW_MB) {
  console.error(
    peak === 0
      ? "::error::The build's heap could not be measured."
      : `::error::${summary} At least ${FAIL_BELOW_MB} MB are needed. See "Build memory" in CONTRIBUTING.md.`,
  );
  process.exit(1);
}
console.log(room < WARN_BELOW_MB ? `::warning::${summary} See "Build memory" in CONTRIBUTING.md.` : summary);
