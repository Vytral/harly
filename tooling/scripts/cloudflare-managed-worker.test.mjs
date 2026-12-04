import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const cloudflareMock = "data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }";
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier === "cloudflare:workers" ? cloudflareMock : specifier, context);
  },
});
const { default: worker, Harly } = await import("../../deploy/cloudflare-managed/worker.js");
hooks.deregister();

const settings = {
  HARLY_URL: "https://hiring.example.com",
  HARLY_INITIAL_ADMIN_EMAIL: "owner@example.com",
  HARLY_SETUP_SECRET: "fixture",
  DATABASE_URL: "postgresql://harly:fixture@database.example.com/harly?sslmode=verify-full",
  BETTER_AUTH_SECRET: "fixture",
  AI_ENCRYPTION_KEY: "fixture",
  STORAGE_UPLOAD_SECRET: "fixture",
  CRON_SECRET: "fixture",
  S3_BUCKET: "fixture",
  S3_REGION: "auto",
  S3_ENDPOINT: "https://storage.example.com",
  S3_ACCESS_KEY_ID: "fixture",
  S3_SECRET_ACCESS_KEY: "fixture",
};

test("managed Worker forwards the request body and normalizes the client address", async () => {
  const calls = [];
  const env = {
    ...settings,
    HARLY_CONTAINER: {
      getByName(name) {
        assert.equal(name, "production");
        return {
          async fetch(request) {
            calls.push(request);
            throw new Error("Origin response lost after mutation");
          },
        };
      },
    },
  };

  const response = await worker.fetch(new Request(`${settings.HARLY_URL}/setup`, {
    method: "POST",
    body: "fixture",
    headers: {
      "CF-Connecting-IP": "192.0.2.10",
      "X-Forwarded-For": "192.0.2.11",
      "X-Forwarded-Host": "attacker.example.com",
    },
  }), env);

  assert.equal(response.status, 503);
  assert.equal(calls.length, 1);
  assert.equal(await calls[0].text(), "fixture");
  assert.equal(calls[0].headers.get("X-Forwarded-For"), "192.0.2.10");
  assert.equal(calls[0].headers.get("X-Forwarded-Host"), null);
  assert.equal(calls[0].headers.get("X-Forwarded-Proto"), "https");
  assert.equal((await worker.fetch(new Request("https://other.example.com/"), env)).status, 404);
});

test("scheduled invocations start and recover the singleton without public traffic", async () => {
  const stored = new Map();
  const starts = [];
  const probes = [];
  const container = {
    running: false,
    images: { harly: "fixture" },
    start(options) {
      this.running = true;
      starts.push(options);
    },
    async setInactivityTimeout(timeout) {
      assert.ok(timeout > 60_000);
    },
    getTcpPort(port) {
      assert.equal(port, 3000);
      return {
        async fetch(url) {
          probes.push(String(url));
          return new Response("healthy");
        },
      };
    },
  };
  const storage = { get: (key) => stored.get(key), put: (key, value) => stored.set(key, value) };
  const app = new Harly({ container, storage }, settings);
  const env = { ...settings, HARLY_CONTAINER: { getByName: () => app } };
  const tasks = [];
  const ctx = { waitUntil: (task) => tasks.push(task) };

  worker.scheduled({}, env, ctx);
  worker.scheduled({}, env, ctx);
  await Promise.all(tasks);
  assert.equal(starts.length, 1);
  assert.equal(starts[0].env.DATABASE_URL, settings.DATABASE_URL);
  assert.equal(starts[0].env.STORAGE_PROVIDER, "s3");
  assert.equal(starts[0].enableInternet, true);
  assert.deepEqual(probes, Array(2).fill("http://localhost/api/health/ready"));

  container.running = false;
  worker.scheduled({}, env, ctx);
  await tasks.at(-1);
  assert.equal(starts.length, 2);
});
