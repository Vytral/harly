import assert from "node:assert/strict";
import test from "node:test";

import { advisoryLockSql, db, getDatabaseUrl, sql, withDatabaseScope } from "../src/client";

const alphaUrl = "postgresql://harly:example@alpha.invalid:5432/harly";
const betaUrl = "postgresql://harly:example@beta.invalid:5432/harly";

function assertClosed(client: ReturnType<typeof advisoryLockSql>) {
  return assert.rejects(Promise.resolve(client.unsafe("select 1")), { code: "CONNECTION_ENDED" });
}

test("uses isolated clients for concurrent scopes and closes reserved pools", async () => {
  const release = Promise.withResolvers<void>();
  const first = withDatabaseScope(alphaUrl, async () => {
    const primary = db.$client;
    const cron = advisoryLockSql("cron");
    const mailbox = advisoryLockSql("mailbox");
    await release.promise;
    assert.equal(getDatabaseUrl(), alphaUrl);
    assert.equal(db.$client, primary);
    assert.equal(sql.options, primary.options);
    assert.equal(advisoryLockSql("cron"), cron);
    assert.notEqual(cron, mailbox);
    assert.equal(primary.options.max, 2);
    assert.equal(cron.options.max, 1);
    assert.equal(mailbox.options.max, 2);
    return [primary, cron, mailbox];
  });
  const second = await withDatabaseScope(betaUrl, async () => {
    assert.equal(getDatabaseUrl(), betaUrl);
    assert.deepEqual(sql.options.host, ["beta.invalid"]);
    return db.$client;
  });
  release.resolve();
  const firstClients = await first;
  assert.notEqual(firstClients[0], second);
  await Promise.all([...firstClients, second].map(assertClosed));
});

test("reuses nested scopes and cleans up without replacing the callback error", async () => {
  const failure = Error("fixture failure");
  const client = await withDatabaseScope(alphaUrl, async () => {
    const primary = db.$client;
    await withDatabaseScope(alphaUrl, () => assert.equal(db.$client, primary));
    assert.equal(await withDatabaseScope(betaUrl, () => getDatabaseUrl()), betaUrl);
    assert.equal(db.$client, primary);
    return primary;
  });
  await assertClosed(client);

  let failingClient: typeof client | undefined;
  await assert.rejects(withDatabaseScope(alphaUrl, () => {
    failingClient = advisoryLockSql("cron");
    throw failure;
  }), failure);
  assert(failingClient);
  await assertClosed(failingClient);
});

test("retains the singleton Node pools outside request scopes", async () => {
  const primary = db.$client;
  const cron = advisoryLockSql("cron");
  await withDatabaseScope(alphaUrl, () => {
    assert.notEqual(db.$client, primary);
    assert.notEqual(advisoryLockSql("cron"), cron);
  });
  assert.equal(db.$client, primary);
  assert.equal(advisoryLockSql("cron"), cron);
});


test("rejects work without an invocation scope in Cloudflare", async () => {
  Object.defineProperty(globalThis, "Cloudflare", { value: {}, configurable: true });
  try {
    assert.throws(() => db.$client, /requires withDatabaseScope/);
    assert.throws(() => advisoryLockSql("cron"), /requires withDatabaseScope/);
    await withDatabaseScope(alphaUrl, () => assert.equal(getDatabaseUrl(), alphaUrl));
  } finally {
    Reflect.deleteProperty(globalThis, "Cloudflare");
  }
});

test("a callback cannot open a new pool after its scope ends", async () => {
  const outside = Promise.withResolvers<void>();
  const result = await withDatabaseScope(alphaUrl, () => ({
    delayed: outside.promise.then(() => {
      assert.throws(() => db.$client, /scope has already closed/);
    }),
  }));
  outside.resolve();
  await result.delayed;
});

test("db can be spied on and restored like the client it stands for", async () => {
  await withDatabaseScope(alphaUrl, () => {
    const real = db.transaction;
    assert.equal("transaction" in db, true);
    assert.equal(typeof Object.getOwnPropertyDescriptor(db, "transaction")?.value, "function");

    // What vi.spyOn does: redefine the property, then restore it.
    const stub = () => "stubbed";
    Object.defineProperty(db, "transaction", { value: stub, writable: true });
    assert.equal(db.transaction as unknown, stub);
    Reflect.deleteProperty(db, "transaction");
    assert.equal(typeof db.transaction, "function");
    assert.notEqual(db.transaction as unknown, stub);
    assert.equal(db.transaction.name, real.name);
  });
});
