import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { db, slackDeliveries, webhookDeliveries, webhookEndpoints } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

/**
 * The Slack queue against a real Postgres and a real local HTTP server standing
 * in for Slack. The bot token carries the behaviour the server should show.
 */
const mocks = vi.hoisted(() => ({
  slackUrl: "",
  /** Behaviour per workspace. */
  behaviour: new Map<string, string>(),
  /** The route test limits the queues to its own rows: other suites share the database. */
  routeSlackIds: [] as string[],
  routeWebhookIds: [] as string[],
}));

vi.mock("@slack/web-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@slack/web-api")>();
  class LocalWebClient extends actual.WebClient {
    constructor(token?: string, options?: import("@slack/web-api").WebClientOptions) {
      super(token, { ...options, slackApiUrl: mocks.slackUrl });
    }
  }
  return { ...actual, WebClient: LocalWebClient };
});
vi.mock("@/lib/slack/config", () => ({
  getWorkspaceSlackConfig: async (workspaceId: string) => ({
    botToken: `xoxb-${mocks.behaviour.get(workspaceId) ?? "ok"}`,
    channelId: "C1",
    events: [],
  }),
}));
vi.mock("@/lib/crypto", () => ({ decryptSecret: () => "secret" }));
// Real HTTP to the local receiver; the SSRF guard would refuse 127.0.0.1.
vi.mock("@/lib/ssrf", () => ({
  safeFetchWebhook: (url: string, init: RequestInit) => fetch(url, init),
}));
vi.mock("@/server/cron-auth", () => ({
  authorizeCron: async () => ({ ok: true, release: async () => undefined }),
}));
vi.mock("@/server/webhooks/dispatch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/webhooks/dispatch")>();
  return {
    ...actual,
    dispatchDueWebhooks: (limit?: number, ids?: string[]) =>
      actual.dispatchDueWebhooks(limit, ids ?? mocks.routeWebhookIds),
  };
});
vi.mock("@/server/notify/slack", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/notify/slack")>();
  return {
    ...actual,
    dispatchDueSlack: (...args: Parameters<typeof actual.dispatchDueSlack>) => {
      if (args.length === 0) return actual.dispatchDueSlack(50, mocks.routeSlackIds);
      return actual.dispatchDueSlack(...args);
    },
  };
});

import { POST } from "@/app/api/cron/webhooks/dispatch/route";
import { dispatchDueSlack } from "@/server/notify/slack";

const TIMINGS = { budgetMs: 700, requestTimeoutMs: 300, concurrency: 3 };

describe.skipIf(!runPipelineIntegration)("Slack delivery queue (database)", () => {
  let server: Server;
  const workspaces: PipelineFixture[] = [];
  /** Delivery texts received by the fake Slack, in order. */
  let received: string[] = [];
  let webhookHits: number[] = [];

  beforeAll(async () => {
    server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        if (request.url === "/hook") {
          webhookHits.push(Date.now());
          return void response.end("ok");
        }
        received.push(new URLSearchParams(body).get("text") ?? "");
        const mode = request.headers.authorization?.replace("Bearer xoxb-", "");
        if (mode === "hang") return;
        if (mode === "stall") {
          response.writeHead(200, { "content-type": "application/json" });
          return void response.write('{"ok":');
        }
        if (mode === "500") return void response.writeHead(500).end("boom");
        if (mode === "429") return void response.writeHead(429, { "retry-after": "40" }).end("slow down");
        if (mode === "close") return void request.socket.destroy();
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, ts: "1" }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    mocks.slackUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    server.close();
    for (const workspace of workspaces) await workspace.cleanup();
  });
  beforeEach(() => {
    received = [];
    webhookHits = [];
  });

  let clock = Date.now() - 3_600_000;
  /** A workspace whose Slack behaves as `behaviour`, with `count` due messages. */
  async function queue(behaviour: string, count = 1) {
    const fixture = await createPipelineFixture();
    workspaces.push(fixture);
    mocks.behaviour.set(fixture.workspaceId, behaviour);
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const [row] = await db
        .insert(slackDeliveries)
        .values({
          workspaceId: fixture.workspaceId,
          event: "application.created",
          channelId: "C1",
          payload: { text: randomUUID(), blocks: [] },
          createdAt: new Date((clock += 1_000)),
        })
        .returning({ id: slackDeliveries.id });
      ids.push(row!.id);
    }
    return { workspaceId: fixture.workspaceId, ids };
  }
  const rows = (ids: string[]) =>
    db.select().from(slackDeliveries).where(inArray(slackDeliveries.id, ids)).orderBy(slackDeliveries.createdAt);
  const run = (ids: string[], timings = TIMINGS) => dispatchDueSlack(50, ids, db, timings);
  const retryInSeconds = (row: { nextRetryAt: Date | null }) => (row.nextRetryAt!.getTime() - Date.now()) / 1000;

  it.each(["hang", "stall", "500", "close"])(
    "makes one request and hands a %s failure to the queue's backoff",
    async (behaviour) => {
      const bad = await queue(behaviour);
      const started = Date.now();

      await expect(run(bad.ids)).resolves.toMatchObject({ processed: 1, failed: 1 });

      expect(Date.now() - started).toBeLessThan(TIMINGS.budgetMs + 500);
      expect(received).toHaveLength(1);
      const [row] = await rows(bad.ids);
      expect(row).toMatchObject({ status: "failed", attempts: 1, lockedBy: null });
      expect(retryInSeconds(row!)).toBeGreaterThan(50);
      expect(retryInSeconds(row!)).toBeLessThan(61);
    },
    5_000,
  );

  it("waits out a Retry-After in the queue and holds that workspace's other messages", async () => {
    const limited = await queue("429", 3);
    const healthy = await queue("ok", 1);

    await run([...limited.ids, ...healthy.ids]);

    const [first, ...others] = await rows(limited.ids);
    expect(first).toMatchObject({ status: "failed", attempts: 1, lastError: "ratelimited" });
    // Slack asked for less than the first backoff step, which stays the minimum:
    // short waits must not use up every attempt within minutes.
    expect(retryInSeconds(first!)).toBeGreaterThan(55);
    expect(retryInSeconds(first!)).toBeLessThan(61);
    expect(others).toHaveLength(2);
    for (const row of others) {
      expect(row).toMatchObject({ status: "pending", attempts: 0, lockedBy: null, lockedAt: null });
      expect(retryInSeconds(row)).toBeGreaterThan(35);
    }
    expect((await rows(healthy.ids))[0]).toMatchObject({ status: "success", attempts: 1 });
    expect(received).toHaveLength(2);
  }, 5_000);

  it("reaches a healthy workspace past hanging ones and releases what it cannot start", async () => {
    const hanging = [await queue("hang", 4), await queue("hang", 4)];
    const healthy = await queue("ok", 1);
    const ids = [...hanging.flatMap((workspace) => workspace.ids), ...healthy.ids];
    const started = Date.now();

    await run(ids);

    expect(Date.now() - started).toBeLessThan(TIMINGS.budgetMs + 500);
    expect((await rows(healthy.ids))[0]).toMatchObject({ status: "success", attempts: 1 });
    for (const workspace of hanging) {
      const after = await rows(workspace.ids);
      expect(after.filter((row) => row.attempts === 0).length).toBeGreaterThanOrEqual(2);
      for (const row of after.filter((r) => r.attempts === 0)) {
        expect(row).toMatchObject({ status: "pending", lockedBy: null, lockedAt: null, nextRetryAt: null });
      }
      expect(after.some((row) => row.status === "processing")).toBe(false);
    }
  }, 5_000);

  it("never posts a message twice with two runs at once", async () => {
    const queued = [await queue("ok", 3), await queue("ok", 3), await queue("ok", 3)];
    const ids = queued.flatMap((workspace) => workspace.ids);
    const timings = { ...TIMINGS, budgetMs: 5_000 };

    await Promise.all([run(ids, timings), run(ids, timings), run(ids, timings)]);

    expect(received).toHaveLength(new Set(received).size);
    expect(received).toHaveLength(9);
    for (const row of await rows(ids)) expect(row).toMatchObject({ status: "success", attempts: 1 });
  }, 10_000);

  it("delivers webhooks at once and finishes the cron route in time while Slack hangs", async () => {
    const hanging = await Promise.all([queue("hang", 3), queue("hang", 3)]);
    mocks.routeSlackIds = hanging.flatMap((workspace) => workspace.ids);
    const [endpoint] = await db
      .insert(webhookEndpoints)
      .values({
        workspaceId: hanging[0]!.workspaceId,
        url: mocks.slackUrl.replace("/api/", "/hook"),
        secretCiphertext: "c",
        secretIv: "i",
        secretTag: "t",
        events: ["application.created"],
      })
      .returning({ id: webhookEndpoints.id });
    const [delivery] = await db
      .insert(webhookDeliveries)
      .values({
        workspaceId: hanging[0]!.workspaceId,
        endpointId: endpoint!.id,
        event: "application.created",
        payload: { event: "application.created" },
      })
      .returning({ id: webhookDeliveries.id });
    mocks.routeWebhookIds = [delivery!.id];
    const started = Date.now();

    const response = await POST(new NextRequest("https://ci.example.invalid/api/cron/webhooks/dispatch", { method: "POST" }));

    // The scheduler gives up after 30 s.
    expect(Date.now() - started).toBeLessThan(25_000);
    expect(webhookHits).toHaveLength(1);
    expect(webhookHits[0]! - started).toBeLessThan(3_000);
    await expect(response.json()).resolves.toMatchObject({ ok: true, success: 1, slack: { failed: 4 } });
  }, 40_000);
});
