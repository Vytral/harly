import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const workflows = path.resolve(fileURLToPath(new URL("../../.github/workflows", import.meta.url)));
const read = (name) => readFileSync(path.join(workflows, name), "utf8");

/** The jobs of a workflow by id, each with its own lines. */
function jobs(source) {
  const [, body] = source.split(/^jobs:\n/m);
  const blocks = body.split(/^(?= {2}[a-z0-9-]+:\n)/m).map((block) => block.replace(/^ {2}#.*\n/gm, ""));
  return new Map(blocks.flatMap((block) => {
    const id = /^ {2}([a-z0-9-]+):\n/.exec(block)?.[1];
    return id ? [[id, block]] : [];
  }));
}

test("the Worker size check runs for changes and never holds back an image release", () => {
  const ci = read("ci.yml");
  assert.match(ci, /^ {2}pull_request:\n {4}branches: \[main\]/m);
  assert.match(ci, /^ {2}push:\n {4}branches: \[main\]/m);
  assert.match(ci, /^ {2}workflow_call:\n {4}inputs:\n {6}release:\n(?: {8}.*\n)*? {8}default: false/m);

  const workers = jobs(ci).get("workers");
  assert.match(workers, /^ {4}if: \$\{\{ !inputs\.release \}\}$/m);
  assert.match(workers, /check:workers/);
  // A skipped job would skip whatever waited for it.
  for (const [id, block] of jobs(ci)) assert.doesNotMatch(block, /^ {4}needs:.*\bworkers\b/m, id);

  const validate = jobs(read("release-image.yml")).get("validate");
  assert.match(validate, /uses: \.\/\.github\/workflows\/ci\.yml\n {4}with:\n {6}release: true\n/);
});
