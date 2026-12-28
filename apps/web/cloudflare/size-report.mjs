// Reads what `wrangler deploy --dry-run` printed, says how much room is left
// under Cloudflare's limit, what is largest and what grew.
//
// It fails above the limit. CI sets HARLY_WORKERS_MIN_HEADROOM_KIB to fail
// earlier, so a pull request cannot use up the last of the room unnoticed.
// HARLY_WORKERS_BASELINE=1 records the current sizes as the ones to compare with.
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Cloudflare's limit for the uncompressed upload, on every plan. */
export const LIMIT_KIB = 64 * 1024;
/** Below this much room it warns: a feature release has added about this much. */
export const WARNING_KIB = 2 * 1024;

const directory = path.dirname(fileURLToPath(import.meta.url));
const output = path.join(directory, "../.open-next");
const baselineFile = path.join(directory, "size-baseline.json");

const bundles = {
  server: "server-functions/default/apps/web/handler.mjs",
  middleware: "middleware/handler.mjs",
  "shared chunks": "shared-chunks.mjs",
  "shared modules": "shared-modules.mjs",
};

/** The uncompressed upload size, or null when wrangler did not print exactly one. */
export function uploadSize(report) {
  const found = [...report.matchAll(/^Total Upload: (\d+(?:\.\d+)?) KiB /gm)];
  return found.length === 1 ? Number(found[0][1]) : null;
}

/**
 * What can be told apart without parsing the bundles: the files wrangler
 * bundles, and each dependency as the bundlers measured it. None of these
 * depend on the folder the build ran in.
 */
export function breakdown(folder = output) {
  const parts = {};
  for (const [name, file] of Object.entries(bundles)) {
    const full = path.join(folder, file);
    if (existsSync(full)) parts[`${name} bundle`] = statSync(full).size;
    if (!existsSync(`${full}.meta.json`)) continue;
    const [{ inputs }] = Object.values(JSON.parse(readFileSync(`${full}.meta.json`, "utf8")).outputs);
    for (const [input, { bytesInOutput }] of Object.entries(inputs)) {
      const segments = input.split("node_modules/");
      // The inlined manifests are written into one of next's files and hold build paths.
      if (segments.length === 1 || /load-manifest(\.external)?\.js$/.test(input)) continue;
      const [scope, rest] = segments.at(-1).split("/");
      const key = `${name}: ${scope.startsWith("@") ? `${scope}/${rest}` : scope}`;
      parts[key] = (parts[key] ?? 0) + bytesInOutput;
    }
  }
  return Object.fromEntries(Object.entries(parts).map(([name, bytes]) => [name, Math.round(bytes / 1024)]));
}

const kib = (value) => `${Math.round(value).toLocaleString("en-US")} KiB`;
const signed = (value) => `${value > 0 ? "+" : "-"}${kib(Math.abs(value))}`;

export function describe(total, current = {}, baseline, { minimum = 0, annotate = false } = {}) {
  const headroom = LIMIT_KIB - total;
  const lines = [`Worker size: ${kib(total)} of ${kib(LIMIT_KIB)}. Headroom: ${kib(headroom)}.`];

  const largest = Object.entries(current).sort((a, b) => b[1] - a[1]).slice(0, 12);
  if (largest.length) {
    lines.push("Largest parts before wrangler minifies them:");
    lines.push(...largest.map(([name, size]) => `  ${kib(size).padStart(11)}  ${name}`));
  }

  if (baseline) {
    lines.push(`Since the baseline: ${signed(total - baseline.total)} in total.`);
    const changes = [...new Set([...Object.keys(current), ...Object.keys(baseline.parts ?? {})])]
      .map((name) => [name, (current[name] ?? 0) - (baseline.parts?.[name] ?? 0)])
      .filter(([, change]) => Math.abs(change) >= 20)
      .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
      .slice(0, 8);
    lines.push(...changes.map(([name, change]) => `  ${signed(change).padStart(12)}  ${name}`));
  }

  let problem = null;
  if (headroom < 0) problem = ["error", "The Worker exceeds Cloudflare’s 64 MiB uncompressed limit."];
  else if (headroom < minimum) {
    problem = ["error", `Less than the ${kib(minimum)} of room that this check requires.`];
  } else if (headroom < WARNING_KIB) {
    problem = ["warning", `Less than ${kib(WARNING_KIB)} left under Cloudflare’s 64 MiB limit.`];
  }
  if (problem) lines.push(annotate ? `::${problem[0]}::${problem[1]}` : problem[1]);
  return { text: lines.join("\n"), failed: problem?.[0] === "error" };
}

function main() {
  const total = uploadSize(readFileSync(process.argv[2], "utf8"));
  if (total === null) {
    console.error("Could not verify the uncompressed Worker upload size.");
    process.exit(1);
  }
  let current = {};
  let baseline;
  // The breakdown only explains the number: failing to build it must not hide it.
  try {
    current = breakdown();
    if (process.env.HARLY_WORKERS_BASELINE === "1") {
      writeFileSync(baselineFile, `${JSON.stringify({ total: Math.round(total), parts: current }, null, 2)}\n`);
    }
    if (existsSync(baselineFile)) baseline = JSON.parse(readFileSync(baselineFile, "utf8"));
  } catch (error) {
    console.warn(`No breakdown: ${error.message}`);
  }
  const { text, failed } = describe(total, current, baseline, {
    minimum: Number(process.env.HARLY_WORKERS_MIN_HEADROOM_KIB ?? 0),
    annotate: process.env.GITHUB_ACTIONS === "true",
  });
  console.log(text);
  if (failed) process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
