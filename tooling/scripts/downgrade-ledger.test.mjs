import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { addedSinceBaseline } from "../rollback/ledger.mjs";

const ledger = JSON.parse(readFileSync(new URL("../rollback/ledger.json", import.meta.url), "utf8"));
const downgrade = readFileSync(new URL("../../packages/db/src/downgrade.ts", import.meta.url), "utf8");

test("every schema addition since 0.6.4 says what a downgrade does with it", () => {
  const missing = addedSinceBaseline().filter((key) => !(key in ledger));
  assert.deepEqual(
    missing,
    [],
    'Add each to tooling/rollback/ledger.json as "ignored" (0.6 ignoring it is safe), "warned", or "rule:<name>" in packages/db/src/downgrade.ts, with a case in tooling/rollback/seed.sql.',
  );
});

test("ledger rules exist", () => {
  for (const [key, value] of Object.entries(ledger)) {
    assert.match(value, /^(ignored|warned|rule:\w+)$/, key);
    if (value.startsWith("rule:")) assert.ok(downgrade.includes(value.slice(5).replace(/^erased_\w+/, "erased_")), key);
  }
});
