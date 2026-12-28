import assert from "node:assert/strict";
import { test } from "node:test";

import { keepAlive } from "../src/background";
import { db, withDatabaseScope } from "../src/client";

// No server is needed: the pool connects on the first query, and none is sent.
const url = "postgresql://user:password@127.0.0.1:1/none";
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const usable = () => typeof db.select === "function";

test("a scope stays open for the work kept alive, and what it starts", async () => {
  const seen: string[] = [];
  await withDatabaseScope(url, () => {
    keepAlive(later(20).then(() => {
      seen.push(`first ${usable()}`);
      keepAlive(later(20).then(() => seen.push(`second ${usable()}`)), "second");
    }), "first");
  });
  assert.deepEqual(seen, ["first true", "second true"]);
});

test("work not kept alive finds the scope closed", async () => {
  let lost: Promise<unknown> | undefined;
  await withDatabaseScope(url, () => {
    lost = later(10).then(usable);
  });
  await assert.rejects(lost!, /scope has already closed/);
});

test("failed work neither fails the request nor holds the scope", async () => {
  const value = await withDatabaseScope(url, () => {
    keepAlive(Promise.reject(new Error("no")), "failing");
    return 1;
  });
  assert.equal(value, 1);
});

test("the wait has a limit, and says so without any data", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  await withDatabaseScope(url, () => {
    for (let i = 0; i < 2; i += 1) keepAlive(new Promise(() => {}), "notices");
  }, { backgroundLimitMs: 30 });
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0]!.arguments[0]), /after 30 ms with unfinished background work: notices x2\./);
});

test("outside a scope it does nothing", () => {
  keepAlive(Promise.resolve(), "none");
  keepAlive(undefined, "none");
});
