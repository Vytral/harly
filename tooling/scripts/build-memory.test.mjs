// CI must build the web app as the image does, or it stays green while the image
// build fails.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
const dockerfile = read("Dockerfile");
const ci = read(".github/workflows/ci.yml");
const build = ci.slice(ci.indexOf("name: Production web build"), ci.indexOf("name: Cloudflare Worker size"));
const WORKER = "HARLY_DISABLE_WEBPACK_BUILD_WORKER";

test("the memory check uses the heap limit of the image", () => {
  const image = /--max-old-space-size=(\d+)/.exec(dockerfile)?.[1];
  assert.ok(image);
  assert.equal(/const IMAGE_LIMIT_MB = (\d+);/.exec(read("apps/web/scripts/check-build-memory.mjs"))?.[1], image);
});

test("CI builds with the image's settings, outside turbo", () => {
  assert.match(build, /run: pnpm --filter web check:build-memory/);
  assert.equal(new RegExp(`${WORKER}(=|: ")1`).test(build), new RegExp(`${WORKER}=1`).test(dockerfile));
});

test("message catalogues are read from disk, not compiled", () => {
  assert.doesNotMatch(read("apps/web/src/i18n/catalogs.ts"), /^import (?!type )[^;]*messages\/[^;]*\.json/m);
});

test("turbo passes on the variables that change a build", () => {
  const passed = JSON.parse(read("turbo.json")).globalPassThroughEnv;
  const used = [...read("apps/web/next.config.ts").matchAll(/process\.env\.(HARLY_[A-Z_]+)/g)].map((match) => match[1]);
  assert.deepEqual(used.filter((name) => !passed.includes(name)), []);
});
