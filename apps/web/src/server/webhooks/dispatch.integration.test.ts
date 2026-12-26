import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";

import { db, webhookDeliveries, webhookEndpoints } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

/** The webhook queue against a real Postgres, with synthetic endpoints. */
const mocks = vi.hoisted(() => ({ safeFetchWebhook: vi.fn() }));

vi.mock("@/lib/crypto", () => ({ decryptSecret: () => "secret" }));
vi.mock("@/lib/ssrf", () => ({ safeFetchWebhook: mocks.safeFetchWebhook }));

import { dispatchDueWebhooks } from "./dispatch";

const TIMINGS = { budgetMs: 500, requestTimeoutMs: 200, concurrency: 3 };
/** Longer than the request timeout, so a slow endpoint never answers in time. */
const SLOW_MS = 400;

describe.skipIf(!runPipelineIntegration)("dispatchDueWebhooks (database)", () => {
  let fx: PipelineFixture;
  let sent: { url: string; deliveryId: string }[];
  let open: Map<string, number>;
  let mostOpenPerEndpoint: number;
  let onSend: (url: string) => Promise<void>;

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(() => {
    sent = [];
    open = new Map();
    mostOpenPerEndpoint = 0;
    onSend = async () => undefined;
    mocks.safeFetchWebhook.mockReset();
    mocks.safeFetchWebhook.mockImplementation(async (url: string, init: RequestInit) => {
      sent.push({ url, deliveryId: new Headers(init.headers).get("X-Harly-Delivery")! });
      open.set(url, (open.get(url) ?? 0) + 1);
      mostOpenPerEndpoint = Math.max(mostOpenPerEndpoint, open.get(url)!);
      try {
        await onSend(url);
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, url.includes("slow") ? SLOW_MS : 5);
          init.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new Error("aborted"));
          });
        });
        return new Response("ok", { status: 200 });
      } finally {
        open.set(url, open.get(url)! - 1);
      }
    });
  });

  let clock = Date.now() - 3_600_000;
  /** An endpoint with `count` due deliveries, older than any queued after it. */
  async function queue(name: string, count: number) {
    const url = `https://${name}-${randomUUID().slice(0, 8)}.example.test/hook`;
    const [endpoint] = await db
      .insert(webhookEndpoints)
      .values({
        workspaceId: fx.workspaceId,
        url,
        secretCiphertext: "c",
        secretIv: "i",
        secretTag: "t",
        events: ["application.created"],
      })
      .returning({ id: webhookEndpoints.id });
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const [row] = await db
        .insert(webhookDeliveries)
        .values({
          workspaceId: fx.workspaceId,
          endpointId: endpoint!.id,
          event: "application.created",
          payload: { event: "application.created" },
          createdAt: new Date((clock += 1_000)),
        })
        .returning({ id: webhookDeliveries.id });
      ids.push(row!.id);
    }
    return { url, ids };
  }

  const rows = async (ids: string[]) =>
    db
      .select()
      .from(webhookDeliveries)
      .where(inArray(webhookDeliveries.id, ids))
      .orderBy(webhookDeliveries.createdAt);

  it("delivers healthy endpoints past a slow one and releases what it cannot finish", async () => {
    const slow = await queue("slow", 4);
    const healthy = await queue("healthy", 4);
    const other = await queue("other", 2);
    const ids = [...slow.ids, ...healthy.ids, ...other.ids];
    const started = Date.now();

    const summary = await dispatchDueWebhooks(50, ids, TIMINGS);

    expect(Date.now() - started).toBeLessThan(TIMINGS.budgetMs + 300);
    expect(summary).toEqual({ processed: 8, success: 6, failed: 2 });
    for (const row of await rows([...healthy.ids, ...other.ids])) {
      expect(row).toMatchObject({ status: "success", attempts: 1 });
    }
    const slowRows = await rows(slow.ids);
    for (const row of slowRows.slice(0, 2)) {
      expect(row).toMatchObject({ status: "failed", attempts: 1, lockedBy: null });
      expect(row.nextRetryAt!.getTime()).toBeGreaterThan(Date.now());
    }
    for (const row of slowRows.slice(2)) {
      expect(row).toMatchObject({ status: "pending", attempts: 0, lockedBy: null, lockedAt: null, nextRetryAt: null });
    }
    // One request at a time per endpoint, oldest first.
    expect(mostOpenPerEndpoint).toBe(1);
    expect(sent.filter((s) => s.url === healthy.url).map((s) => s.deliveryId)).toEqual(healthy.ids);
  });

  it("never sends a delivery twice with two workers at once", async () => {
    const first = await queue("first", 5);
    const second = await queue("second", 5);
    const ids = [...first.ids, ...second.ids];
    const timings = { ...TIMINGS, budgetMs: 5_000 };

    await Promise.all([
      dispatchDueWebhooks(6, ids, timings),
      dispatchDueWebhooks(6, ids, timings),
    ]);
    await dispatchDueWebhooks(50, ids, timings);

    expect(sent.map((s) => s.deliveryId).sort()).toEqual([...ids].sort());
  });

  it("claims for every endpoint, not only for the one with the oldest backlog", async () => {
    const slow = await queue("slow", 5);
    const healthy = await queue("healthy", 1);

    await dispatchDueWebhooks(3, [...slow.ids, ...healthy.ids], TIMINGS);

    expect((await rows(healthy.ids))[0]).toMatchObject({ status: "success" });
  });

  it("reaches a healthy endpoint behind several slow ones with older backlogs", async () => {
    const slow = [];
    for (let index = 0; index < 4; index += 1) slow.push(...(await queue("slow", 4)).ids);
    const healthy = await queue("healthy", 1);

    await dispatchDueWebhooks(50, [...slow, ...healthy.ids], TIMINGS);

    expect((await rows(healthy.ids))[0]).toMatchObject({ status: "success", attempts: 1 });
  });

  it("records a reply that contains a NUL byte, so it is not sent again", async () => {
    const nul = await queue("nul", 1);
    mocks.safeFetchWebhook.mockImplementation(async () => new Response("o\0k", { status: 200 }));

    await dispatchDueWebhooks(50, nul.ids, TIMINGS);

    expect((await rows(nul.ids))[0]).toMatchObject({ status: "success", attempts: 1, responseBody: "ok" });
  });

  it("releases only the claims it still holds", async () => {
    const slow = await queue("slow", 3);
    const taken = slow.ids[2]!;
    onSend = async () => {
      await db
        .update(webhookDeliveries)
        .set({ lockedBy: "another-worker" })
        .where(eq(webhookDeliveries.id, taken));
    };

    await dispatchDueWebhooks(50, slow.ids, { ...TIMINGS, budgetMs: 250 });

    expect((await rows([taken]))[0]).toMatchObject({ status: "processing", lockedBy: "another-worker" });
    await db.update(webhookDeliveries).set({ status: "exhausted" }).where(eq(webhookDeliveries.id, taken));
  });

  it("gives up after the request timeout even when the request ignores the signal", async () => {
    const stuck = await queue("stuck", 1);
    mocks.safeFetchWebhook.mockImplementation(() => new Promise(() => undefined));

    await expect(dispatchDueWebhooks(50, stuck.ids, TIMINGS)).resolves.toMatchObject({ failed: 1 });
    expect((await rows(stuck.ids))[0]).toMatchObject({ status: "failed", attempts: 1 });
  });

  it("carries on with the rest when an outcome cannot be recorded", async () => {
    const broken = await queue("broken", 1);
    const healthy = await queue("healthy", 1);
    const update = vi.spyOn(db, "update").mockImplementationOnce(() => {
      throw new Error("connection lost");
    });

    await expect(
      dispatchDueWebhooks(50, [...broken.ids, ...healthy.ids], { ...TIMINGS, concurrency: 1 }),
    ).rejects.toThrow("connection lost");
    update.mockRestore();

    expect((await rows(healthy.ids))[0]).toMatchObject({ status: "success" });
    // Still locked: the five minute recovery sends it again.
    expect((await rows(broken.ids))[0]).toMatchObject({ status: "processing", attempts: 0 });
  });
});
