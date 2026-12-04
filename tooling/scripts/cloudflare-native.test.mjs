import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const stubs = new Map([
  ["cloudflare:workers", "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }"],
  ["../.open-next/worker.js", "export default { fetch: (...args) => globalThis.harlyWorkersNextFixture(...args) }"],
  ["../src/lib/image-processor-worker-svg.ts", "export const renderWorkerSvg = () => {};"],
  ["@harly/db", "export const sql = async () => []; export const withDatabaseScope = async (_url, fn) => fn();"],
]);
const loader = registerHooks({
  resolve(specifier, context, nextResolve) {
    const stub = stubs.get(specifier);
    return nextResolve(stub ? `data:text/javascript,${encodeURIComponent(stub)}` : specifier, context);
  },
});
const { HarlyJob, seedSchedules } = await import("../../apps/web/cloudflare/jobs.js");
const { HarlyRealtime } = await import("../../apps/web/cloudflare/realtime.js");
const { default: worker } = await import("../../apps/web/cloudflare/worker.js");
loader.deregister();

test("the Workers scheduler seeds the shared jobs and preserves their cadence", async () => {
  const objects = new Map();
  const invocations = [];
  const env = {
    CRON_SECRET: "fixture",
    HARLY_URL: "https://hiring.example.com",
    WORKER_SELF_REFERENCE: {
      async fetch(url, request) {
        invocations.push({ url, request });
        return new Response(null, { status: 200 });
      },
    },
    HARLY_JOBS: {
      getByName(name) {
        if (!objects.has(name)) {
          const state = { alarm: null };
          const storage = {
            get: async (key) => state[key],
            put: async (key, value) => { state[key] = value; },
            getAlarm: async () => state.alarm,
            setAlarm: async (time) => { state.alarm = time; },
          };
          const ctx = { storage, blockConcurrencyWhile: (fn) => fn() };
          objects.set(name, { state, instance: new HarlyJob(ctx, env) });
        }
        return objects.get(name).instance;
      },
    },
  };

  await seedSchedules(env);
  const { state, instance } = objects.get("automations");
  const initialAlarm = state.alarm;
  await seedSchedules(env);
  assert.equal(state.alarm, initialAlarm);
  assert.ok(!objects.has("demo-reset"));

  const started = Date.now();
  await instance.alarm();
  assert.equal(invocations[0].url.pathname, "/api/cron/automations");
  assert.equal(invocations[0].request.headers.Authorization, "Bearer fixture");
  assert.ok(state.alarm >= started + 10_000);
  assert.ok(state.alarm <= Date.now() + 10_000);
});

test("workspace rooms keep subscribers separate and clean up on cancellation", async () => {
  const first = new HarlyRealtime({}, {});
  const second = new HarlyRealtime({}, {});
  const response = await first.fetch(new Request("https://realtime.internal/?workspace=first"));
  const reader = response.body.getReader();
  try {
    const decoder = new TextDecoder();
    assert.equal(decoder.decode((await reader.read()).value), 'event: ready\ndata: {"workspaceId":"first"}\n\n');
    const publish = (room, body) => room.fetch(new Request("https://realtime.internal/", { method: "POST", body }));
    await publish(second, "other workspace");
    await publish(first, "event: invalidation\n\n");
    assert.equal(decoder.decode((await reader.read()).value), "event: invalidation\n\n");
  } finally {
    await reader.cancel();
  }
});

test("the Workers entry point preserves streaming and deferred app work", async () => {
  const pending = [];
  const context = { waitUntil: (work) => pending.push(work), passThroughOnException() {} };
  let completed = false;
  globalThis.harlyWorkersNextFixture = async (_request, env, ctx) => {
    assert.equal(env.STORAGE_PROVIDER, "s3");
    assert.deepEqual(env.HARLY_CATALOGS.es, { locale: "es" });
    assert.deepEqual(await env.HARLY_READ_FONT(), new Uint8Array([0, 1, 2]));
    ctx.waitUntil(Promise.resolve().then(() => { completed = true; }));
    const headers = new Headers();
    headers.append("Set-Cookie", "a=1; Path=/");
    headers.append("Set-Cookie", "b=2; Path=/");
    return new Response(new TextEncoder().encode("stream"), { headers });
  };

  try {
    const request = new Request("https://hiring.example.com/");
    const missing = await worker.fetch(request, { DATABASE_URL: "postgresql://db.example.com/db" }, context);
    assert.equal(missing.status, 503);
    const result = await worker.fetch(request, {
      DATABASE_URL: "postgresql://db.example.com/db?sslmode=verify-full",
      ASSETS: {
        fetch(resource) {
          const file = new URL(resource.url).pathname.split("/").at(-1);
          if (file.endsWith(".ttf")) return new Response(new Uint8Array([0, 1, 2]));
          return Response.json({ locale: file.replace(".json", "") });
        },
      },
    }, context);
    assert.equal(await result.text(), "stream");
    assert.deepEqual(result.headers.getSetCookie(), ["a=1; Path=/", "b=2; Path=/"]);
    await Promise.all(pending);
    assert.equal(completed, true);
  } finally {
    delete globalThis.harlyWorkersNextFixture;
  }
});
