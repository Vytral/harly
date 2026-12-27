import { randomUUID } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, sql } from "drizzle-orm";

import { NEW_SIGNATURE_HEADER, REPLAY_HEADER, SIGNATURE_HEADER, verifyWebhookSignature } from "@harly/api";
import {
  candidates,
  cronRuns,
  db,
  domainEventOutbox,
  jobs,
  member,
  notifications,
  teamEmailQueue,
  user,
  webhookDeliveries,
  webhookDeliveryAttempts,
  webhookEndpoints,
} from "@harly/db";

import {
  createWebhookEndpoint,
  finishWebhookSecretRotation,
  rotateWebhookSecret,
  serializeWebhookEndpoint,
  updateWebhookEndpoint,
  getWebhookEndpoint,
  type DeveloperCaller,
} from "@/features/developers/data";
import {
  replayFailedWebhookDeliveries,
  replayWebhookDelivery,
  searchWebhookDeliveries,
} from "@/features/developers/delivery-log";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

import { dispatchDueWebhooks } from "./dispatch";
import { emitWebhookEvent } from "./emit";
import {
  pauseFailingEndpoints,
  purgeOldWebhookBodies,
  retireOldSecrets,
  webhookRetentionDays,
} from "./maintenance";
import { recoverWebhookDeliveries } from "./recover";

/**
 * The receiver is plain HTTP on loopback, which the real rules refuse whatever
 * the settings. Everything else goes through them; `strict` turns this off.
 */
const net = vi.hoisted(() => {
  // Real encryption, so a stored secret is checked as it is stored.
  process.env.AI_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  return { strict: false };
});
vi.mock("@/lib/ssrf", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/ssrf")>();
  const local = (url: string) => !net.strict && url.startsWith("http://127.0.0.1:");
  return {
    ...real,
    validateWebhookUrl: async (url: string) => (local(url) ? new URL(url) : real.validateWebhookUrl(url)),
    safeFetchWebhook: (url: string, init: RequestInit) =>
      local(url) ? fetch(url, init) : real.safeFetchWebhook(url, init),
  };
});
// Workflow and chat side effects are not what is under test.
vi.mock("@/features/automations/dispatch", () => ({ dispatchWorkflowEvent: async () => undefined }));

type Received = { path: string; headers: IncomingHttpHeaders; body: string };

describe.skipIf(!runPipelineIntegration)("webhook endpoints (database and a local receiver)", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  let server: Server;
  let base: string;
  let received: Received[];
  let answer: number;
  let onRequest: (request: Received) => Promise<void>;
  let caller: DeveloperCaller;
  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    caller = { workspaceId: fx.workspaceId, type: "secret", scopes: ["webhooks:read", "webhooks:write"] };
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", async () => {
        const entry = { path: request.url!, headers: request.headers, body: Buffer.concat(chunks).toString() };
        received.push(entry);
        await onRequest(entry);
        response.writeHead(answer).end("noted");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server?.closeAllConnections();
    server?.close();
    await fx?.cleanup();
    await other?.cleanup();
  });
  beforeEach(async () => {
    received = [];
    answer = 200;
    onRequest = async () => undefined;
    await db.delete(webhookEndpoints).where(eq(webhookEndpoints.workspaceId, fx.workspaceId));
    await db.delete(domainEventOutbox).where(eq(domainEventOutbox.workspaceId, fx.workspaceId));
    await db.execute(sql`delete from rate_limit_buckets where key like 'webhook%'`);
  });

  async function endpoint(input: { events?: string[]; filters?: { jobIds?: string[]; departments?: string[] } } = {}) {
    const name = randomUUID().slice(0, 8);
    const created = await createWebhookEndpoint({
      caller,
      workspaceId: fx.workspaceId,
      url: `${base}/${name}`,
      events: input.events ?? ["candidate.created", "application.owner_changed"],
      filters: input.filters,
    });
    return { id: created.endpoint.id, secret: created.secret, path: `/${name}` };
  }
  const read = (id: string) => getWebhookEndpoint({ workspaceId: fx.workspaceId, id });
  const log = (endpointId: string) =>
    db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.endpointId, endpointId))
      .orderBy(asc(webhookDeliveries.createdAt));
  const signed = (request: Received, header: string, secret: string) =>
    verifyWebhookSignature({ secret, body: request.body, header: (request.headers[header] as string) ?? null });

  /** Only this file's queue: the database is shared with the other files. */
  async function sendDue() {
    const due = await db
      .select({ id: webhookDeliveries.id })
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.workspaceId, fx.workspaceId));
    if (due.length === 0) return { processed: 0, success: 0, failed: 0 };
    return dispatchDueWebhooks(50, due.map((d) => d.id));
  }
  /** Rebuilds from events put far in the past, where no other file has any. */
  async function rebuild(batchSize?: number) {
    await recoverWebhookDeliveries({ now: new Date("2001-01-01T01:00:00Z"), batchSize });
  }
  async function row(
    endpointId: string,
    values: Partial<typeof webhookDeliveries.$inferInsert> = {},
  ) {
    const eventId = randomUUID();
    const [inserted] = await db
      .insert(webhookDeliveries)
      .values({
        workspaceId: fx.workspaceId,
        endpointId,
        event: "candidate.created",
        payload: { event: "candidate.created", eventId, data: { note: "body" } },
        ...values,
      })
      .returning();
    return inserted!;
  }
  const candidateEvent = async () => {
    const { candidateId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    return { candidate: { id: candidateId } };
  };
  async function emitAndSend(data?: Record<string, unknown>) {
    await emitWebhookEvent(fx.workspaceId, "candidate.created", data ?? (await candidateEvent()), { quiet: true });
    await sendDue();
  }
  /** The immediate send of an emission runs beside the test. */
  const arrived = (count: number) => vi.waitFor(() => expect(received.length).toBe(count), { timeout: 3000 });

  it("signs as before until somebody rotates, and sends both signatures during the overlap", async () => {
    const hook = await endpoint();
    await emitAndSend();
    await arrived(1);
    expect(signed(received[0]!, SIGNATURE_HEADER, hook.secret)).toBe(true);
    expect(received[0]!.headers[NEW_SIGNATURE_HEADER]).toBeUndefined();
    expect(received[0]!.headers[REPLAY_HEADER]).toBeUndefined();

    const rotated = await rotateWebhookSecret({ caller, workspaceId: fx.workspaceId, id: hook.id });
    await emitAndSend();
    await arrived(2);
    expect(signed(received[1]!, SIGNATURE_HEADER, hook.secret)).toBe(true);
    expect(signed(received[1]!, NEW_SIGNATURE_HEADER, rotated.secret)).toBe(true);
    expect(signed(received[1]!, SIGNATURE_HEADER, rotated.secret)).toBe(false);

    // Stored encrypted, and never part of what is read back.
    const stored = JSON.stringify(await read(hook.id));
    expect(stored).not.toContain(rotated.secret);
    expect(stored).not.toContain(hook.secret);
    const shown = JSON.stringify(serializeWebhookEndpoint(await read(hook.id)));
    expect(shown).not.toMatch(/ciphertext|whsec_/i);

    // The switch is applied at send time, before any job removes the old secret.
    await db
      .update(webhookEndpoints)
      .set({ secretSwitchAt: new Date(Date.now() - 1000) })
      .where(eq(webhookEndpoints.id, hook.id));
    await emitAndSend();
    await arrived(3);
    expect(signed(received[2]!, SIGNATURE_HEADER, rotated.secret)).toBe(true);
    expect(received[2]!.headers[NEW_SIGNATURE_HEADER]).toBeUndefined();

    expect(await retireOldSecrets()).toBeGreaterThanOrEqual(1);
    expect(await read(hook.id)).toMatchObject({ previousSecretCiphertext: null, secretSwitchAt: null });
  });

  it("keeps one new secret when rotation is pressed twice, and replaces at once when asked", async () => {
    const hook = await endpoint();
    const both = await Promise.allSettled([
      rotateWebhookSecret({ caller, workspaceId: fx.workspaceId, id: hook.id }),
      rotateWebhookSecret({ caller, workspaceId: fx.workspaceId, id: hook.id }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const winner = both.find((r) => r.status === "fulfilled")!.value;
    await emitAndSend();
    await arrived(1);
    expect(signed(received[0]!, SIGNATURE_HEADER, hook.secret)).toBe(true);
    expect(signed(received[0]!, NEW_SIGNATURE_HEADER, winner.secret)).toBe(true);

    const leaked = await rotateWebhookSecret({ caller, workspaceId: fx.workspaceId, id: hook.id, overlapHours: 0 });
    await emitAndSend();
    await arrived(2);
    expect(signed(received[1]!, SIGNATURE_HEADER, leaked.secret)).toBe(true);
    expect(received[1]!.headers[NEW_SIGNATURE_HEADER]).toBeUndefined();

    await rotateWebhookSecret({ caller, workspaceId: fx.workspaceId, id: hook.id });
    await finishWebhookSecretRotation({ caller, workspaceId: fx.workspaceId, id: hook.id });
    expect((await read(hook.id)).secretSwitchAt).toBeNull();
  });

  it("uses the new pair for what is still queued when the secret rotates mid-run", async () => {
    const hook = await endpoint();
    await row(hook.id);
    await row(hook.id);
    let rotated: { secret: string } | undefined;
    onRequest = async () => {
      rotated ??= await rotateWebhookSecret({ caller, workspaceId: fx.workspaceId, id: hook.id });
    };
    await sendDue();
    expect(received).toHaveLength(2);
    expect(received[0]!.headers[NEW_SIGNATURE_HEADER]).toBeUndefined();
    expect(signed(received[1]!, NEW_SIGNATURE_HEADER, rotated!.secret)).toBe(true);
  });

  it("queues while paused, holds what is behind a pause made mid-run, and resumes in order", async () => {
    const hook = await endpoint();
    const first = await row(hook.id);
    const second = await row(hook.id);
    onRequest = async () => {
      await updateWebhookEndpoint({ caller, workspaceId: fx.workspaceId, id: hook.id, patch: { paused: true } });
    };
    expect(await sendDue()).toEqual({ processed: 1, success: 1, failed: 0 });
    onRequest = async () => undefined;

    await emitAndSend();
    expect(received).toHaveLength(1);
    const waiting = (await log(hook.id)).filter((d) => d.status === "pending");
    expect(waiting.map((d) => d.id)).toContain(second.id);
    expect(waiting).toHaveLength(2);
    expect(waiting.every((d) => d.attempts === 0 && d.lockedBy === null)).toBe(true);

    // A test ping is the one thing that reaches a paused endpoint.
    const ping = await row(hook.id, { event: "webhook.test", payload: { event: "webhook.test", data: {} } });
    await dispatchDueWebhooks(1, [ping.id], { includePaused: true });
    expect(received).toHaveLength(2);

    await updateWebhookEndpoint({ caller, workspaceId: fx.workspaceId, id: hook.id, patch: { paused: false } });
    await sendDue();
    expect(received.slice(2).map((r) => r.headers["x-harly-delivery"])).toEqual([second.id, waiting[1]!.id]);
    expect(first.id).toBeDefined();
  });

  it("filters by job when emitting, when rebuilding and when replaying", async () => {
    const elsewhere = await fx.addJob();
    const [sales] = await db.update(jobs).set({ department: "Sales " }).where(eq(jobs.id, elsewhere.jobId)).returning();
    const mine = await endpoint({ filters: { jobIds: [fx.jobId] } });
    const bySales = await endpoint({ filters: { departments: ["sales"] } });
    const all = await endpoint();

    const here = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const there = await fx.addApplication({ stageId: elsewhere.stages.applied!.id, jobId: sales!.id });
    // The payload names the application only, so the job is read from it.
    for (const { applicationId } of [here, there]) {
      await emitWebhookEvent(
        fx.workspaceId,
        "application.owner_changed",
        { application: { id: applicationId }, fromOwnerId: null, toOwnerId: fx.userId },
        { quiet: true },
      );
    }
    // No job: every endpoint that selected it.
    await emitAndSend();
    const about = async (id: string) =>
      (await log(id)).map((d) => (d.payload as { data: { application?: { id: string } } }).data.application?.id ?? "no job");
    expect(await about(mine.id)).toEqual([here.applicationId, "no job"]);
    expect(await about(bySales.id)).toEqual([there.applicationId, "no job"]);
    expect(await about(all.id)).toEqual([here.applicationId, there.applicationId, "no job"]);

    await db.delete(webhookDeliveries).where(eq(webhookDeliveries.workspaceId, fx.workspaceId));
    const then = new Date("2001-01-01T00:30:00Z");
    await db.update(webhookEndpoints).set({ createdAt: new Date("2000-01-01T00:00:00Z") }).where(eq(webhookEndpoints.workspaceId, fx.workspaceId));
    await db.update(domainEventOutbox).set({ createdAt: then }).where(eq(domainEventOutbox.workspaceId, fx.workspaceId));
    // A batch smaller than what is filtered out must not stall the rebuild.
    await rebuild(1);
    await rebuild(1);
    await rebuild();
    expect((await about(mine.id)).sort()).toEqual([here.applicationId, "no job"].sort());
    expect((await about(bySales.id)).sort()).toEqual([there.applicationId, "no job"].sort());

    const [original] = await log(all.id);
    await updateWebhookEndpoint({ caller, workspaceId: fx.workspaceId, id: all.id, patch: { filters: { jobIds: [elsewhere.jobId] } } });
    const wanted = (original!.payload as { data: { application?: { id: string } } }).data.application?.id;
    if (wanted === here.applicationId) {
      await expect(
        replayWebhookDelivery({ caller, workspaceId: fx.workspaceId, endpointId: all.id, deliveryId: original!.id }),
      ).rejects.toMatchObject({ reason: "notSubscribed" });
    }
    await db.update(webhookDeliveries).set({ status: "dead_letter" }).where(eq(webhookDeliveries.endpointId, all.id));
    const result = await replayFailedWebhookDeliveries({
      caller, workspaceId: fx.workspaceId, endpointId: all.id, since: new Date(Date.now() - 3_600_000),
    });
    expect(result).toMatchObject({ queued: 2, skipped: 1 });

    await expect(
      updateWebhookEndpoint({ caller, workspaceId: fx.workspaceId, id: all.id, patch: { filters: { jobIds: [other.jobId] } } }),
    ).rejects.toMatchObject({ reason: "unknownJob" });
  });

  it("never sends an event the endpoint did not select", async () => {
    const hook = await endpoint({ events: ["application.owner_changed"] });
    await emitAndSend();
    expect(await log(hook.id)).toEqual([]);
  });

  it("replays with the same event id and a mark, once however often it is pressed", async () => {
    const hook = await endpoint();
    await emitAndSend(await candidateEvent());
    await arrived(1);
    const [original] = await log(hook.id);
    const input = { caller, workspaceId: fx.workspaceId, endpointId: hook.id, deliveryId: original!.id };
    await updateWebhookEndpoint({ caller, workspaceId: fx.workspaceId, id: hook.id, patch: { paused: true } });
    const pressed = await Promise.all([replayWebhookDelivery(input), replayWebhookDelivery(input)]);
    expect(pressed[0].id).toBe(pressed[1].id);
    expect(await log(hook.id)).toHaveLength(2);
    await updateWebhookEndpoint({ caller, workspaceId: fx.workspaceId, id: hook.id, patch: { paused: false } });
    await sendDue();
    expect(received).toHaveLength(2);
    expect(received[1]!.body).toBe(received[0]!.body);
    expect(received[1]!.headers["x-harly-event-id"]).toBe(received[0]!.headers["x-harly-event-id"]);
    expect(received[1]!.headers[REPLAY_HEADER]).toBe(original!.id);
    const elsewhere = await endpoint();
    await expect(replayWebhookDelivery({ ...input, endpointId: elsewhere.id })).rejects.toMatchObject({ code: "not_found" });
  });

  it("replays many once, oldest first and bounded, and takes over from automatic retries", async () => {
    const hook = await endpoint();
    await updateWebhookEndpoint({ caller, workspaceId: fx.workspaceId, id: hook.id, patch: { paused: true } });
    const failed = await row(hook.id, { status: "failed", attempts: 1, nextRetryAt: new Date(Date.now() + 60_000) });
    for (let i = 0; i < 4; i++) await row(hook.id, { status: "dead_letter" });
    await row(hook.id, { status: "success" });
    const since = new Date(Date.now() - 3_600_000);
    const input = { caller, workspaceId: fx.workspaceId, endpointId: hook.id, since };

    const first = await replayFailedWebhookDeliveries({ ...input, limit: 2 });
    expect(first).toMatchObject({ queued: 2, hasMore: true });
    const [a, b] = await Promise.all([replayFailedWebhookDeliveries(input), replayFailedWebhookDeliveries(input)]);
    expect(a.queued + b.queued).toBe(3);
    expect((await replayFailedWebhookDeliveries(input)).queued).toBe(0);

    const rows = await log(hook.id);
    const replays = rows.filter((d) => d.replayOfId);
    expect(new Set(replays.map((d) => d.replayOfId)).size).toBe(5);
    expect(replays).toHaveLength(5);
    expect(rows.find((d) => d.id === failed.id)).toMatchObject({ status: "dead_letter", nextRetryAt: null, deadLetteredAt: null });

    // Once the replays have arrived, the originals stay replayed.
    await db
      .update(webhookDeliveries)
      .set({ status: "success" })
      .where(and(eq(webhookDeliveries.endpointId, hook.id), sql`${webhookDeliveries.replayOfId} is not null`));
    expect((await replayFailedWebhookDeliveries(input)).queued).toBe(0);
    // Six calls in ten minutes per endpoint; five were made.
    await replayFailedWebhookDeliveries(input);
    await expect(replayFailedWebhookDeliveries(input)).rejects.toMatchObject({ code: "rate_limited" });
  });

  it("refuses another workspace and a key without the scope", async () => {
    const hook = await endpoint();
    const delivery = await row(hook.id, { status: "dead_letter" });
    const stranger: DeveloperCaller = { workspaceId: other.workspaceId, type: "secret", scopes: ["webhooks:read", "webhooks:write"] };
    const reader: DeveloperCaller = { ...caller, scopes: ["webhooks:read"] };
    for (const actor of [
      { caller: stranger, workspaceId: other.workspaceId },
      { caller: stranger, workspaceId: fx.workspaceId },
      { caller: reader, workspaceId: fx.workspaceId },
    ]) {
      await expect(replayWebhookDelivery({ ...actor, endpointId: hook.id, deliveryId: delivery.id })).rejects.toThrow();
      await expect(replayFailedWebhookDeliveries({ ...actor, endpointId: hook.id, since: new Date(0) })).rejects.toThrow();
      await expect(rotateWebhookSecret({ ...actor, id: hook.id })).rejects.toThrow();
      await expect(finishWebhookSecretRotation({ ...actor, id: hook.id })).rejects.toThrow();
      await expect(updateWebhookEndpoint({ ...actor, id: hook.id, patch: { paused: true } })).rejects.toThrow();
    }
    await expect(
      searchWebhookDeliveries({ caller: stranger, workspaceId: other.workspaceId, endpointId: hook.id }),
    ).resolves.toMatchObject({ rows: [] });
    expect(await log(hook.id)).toHaveLength(1);
  });

  it("does not send a replay about someone erased since it was queued", async () => {
    const hook = await endpoint();
    const { candidateId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const original = await row(hook.id, {
      status: "success",
      payload: { event: "candidate.created", eventId: randomUUID(), data: { candidate: { id: candidateId, firstName: "Alex" } } },
    });
    await updateWebhookEndpoint({ caller, workspaceId: fx.workspaceId, id: hook.id, patch: { paused: true } });
    const input = { caller, workspaceId: fx.workspaceId, endpointId: hook.id, deliveryId: original.id };
    const replay = await replayWebhookDelivery(input);
    await db.update(candidates).set({ anonymizedAt: new Date() }).where(eq(candidates.id, candidateId));
    await updateWebhookEndpoint({ caller, workspaceId: fx.workspaceId, id: hook.id, patch: { paused: false } });
    await sendDue();
    expect(received).toEqual([]);
    const after = (await log(hook.id)).find((d) => d.id === replay.id)!;
    expect(after.status).toBe("dead_letter");
    expect(JSON.stringify(after.payload)).not.toContain("Alex");
    await expect(replayWebhookDelivery(input)).rejects.toMatchObject({ reason: "subjectErased" });
  });

  it("pauses an endpoint that keeps failing, once, and tells who manages integrations", async () => {
    const boss = `boss-${randomUUID().slice(0, 8)}`;
    const reviewer = `reviewer-${randomUUID().slice(0, 8)}`;
    for (const [id, role] of [[boss, "admin"], [reviewer, "member"]] as const) {
      await db.insert(user).values({ id, name: id, email: `${id}@example.test`, createdAt: new Date(), updatedAt: new Date() });
      await db.insert(member).values({ id, organizationId: fx.workspaceId, userId: id, role, createdAt: new Date() });
    }
    const dead = await endpoint();
    const healthy = await endpoint();
    const few = await endpoint();
    const giveUp = (id: string, count: number) =>
      db.insert(webhookDeliveries).values(
        Array.from({ length: count }, () => ({
          workspaceId: fx.workspaceId,
          endpointId: id,
          event: "candidate.created",
          payload: {},
          status: "dead_letter",
          deadLetteredAt: new Date(Date.now() + 1000),
        })),
      );
    await giveUp(dead.id, 20);
    await giveUp(healthy.id, 25);
    await row(healthy.id, { status: "success", deliveredAt: new Date(Date.now() - 3_600_000) });
    await giveUp(few.id, 19);

    // A scheduler is running, so email can wait for the digest.
    const beat = randomUUID();
    await db.insert(cronRuns).values({ job: "email-outbox", runId: beat, status: "succeeded", durationMs: 1, counters: {} });
    const counts = await Promise.all([pauseFailingEndpoints(), pauseFailingEndpoints()]);
    expect(counts[0] + counts[1]).toBe(1);
    expect((await read(dead.id)).pausedAt).not.toBeNull();
    expect((await read(healthy.id)).pausedAt).toBeNull();
    expect((await read(few.id)).pausedAt).toBeNull();

    const notices = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.type, "webhook.paused")));
    expect(notices.map((n) => n.userId)).toEqual([boss]);
    expect(notices[0]!.body).toContain("127.0.0.1");
    expect(notices[0]!.body).not.toContain(dead.path);
    const queued = await db
      .select()
      .from(teamEmailQueue)
      .where(and(eq(teamEmailQueue.workspaceId, fx.workspaceId), eq(teamEmailQueue.type, "webhook.paused")));
    expect(queued.map((q) => q.userId)).toEqual([boss]);
    await db.delete(cronRuns).where(eq(cronRuns.runId, beat));

    // Resuming starts the count again.
    await updateWebhookEndpoint({ caller, workspaceId: fx.workspaceId, id: dead.id, patch: { paused: false } });
    await db.update(webhookEndpoints).set({ updatedAt: new Date(Date.now() + 5000) }).where(eq(webhookEndpoints.id, dead.id));
    expect(await pauseFailingEndpoints()).toBe(0);
  });

  it("removes old bodies and answers, gives up what still waits, and keeps the log", async () => {
    const hook = await endpoint();
    await updateWebhookEndpoint({ caller, workspaceId: fx.workspaceId, id: hook.id, patch: { paused: true } });
    const old = new Date(Date.now() - 91 * 86_400_000);
    const sent = await row(hook.id, { status: "success", createdAt: old, responseBody: "their answer" });
    await db.insert(webhookDeliveryAttempts).values({
      workspaceId: fx.workspaceId, deliveryId: sent.id, attempt: 1, status: "success", responseBody: "their answer", startedAt: old,
    });
    const stuck = await row(hook.id, { status: "pending", createdAt: old });
    const recent = await row(hook.id, { status: "success", responseBody: "kept" });

    expect(await purgeOldWebhookBodies(db, { days: 0 })).toEqual({ expired: 0, purged: 0 });
    const result = await purgeOldWebhookBodies(db, { days: 90 });
    expect(result.purged).toBeGreaterThanOrEqual(2);
    const rows = await log(hook.id);
    const byId = new Map(rows.map((d) => [d.id, d]));
    expect(byId.get(sent.id)!.payload).toMatchObject({ purged: true, eventId: (sent.payload as { eventId: string }).eventId });
    expect(JSON.stringify(byId.get(sent.id))).not.toMatch(/body|their answer/);
    expect(byId.get(stuck.id)).toMatchObject({ status: "dead_letter" });
    expect(byId.get(recent.id)).toMatchObject({ responseBody: "kept" });
    const [attempt] = await db.select().from(webhookDeliveryAttempts).where(eq(webhookDeliveryAttempts.deliveryId, sent.id));
    expect(attempt!.responseBody).toBeNull();
    await expect(
      replayWebhookDelivery({ caller, workspaceId: fx.workspaceId, endpointId: hook.id, deliveryId: sent.id }),
    ).rejects.toMatchObject({ reason: "bodyRemoved" });
    expect([webhookRetentionDays(undefined), webhookRetentionDays("0"), webhookRetentionDays("1"), webhookRetentionDays("x")]).toEqual([90, 0, 7, 90]);
  });

  it("pages through the log without repeating or skipping, and finds by id, status and text", async () => {
    const hook = await endpoint();
    // Several rows in one statement share `created_at` to the microsecond.
    const rows = await db
      .insert(webhookDeliveries)
      .values(
        Array.from({ length: 7 }, (_, i) => ({
          workspaceId: fx.workspaceId,
          endpointId: hook.id,
          event: i === 3 ? "application.owner_changed" : "candidate.created",
          payload: { eventId: randomUUID(), aggregate: { type: "candidate", id: randomUUID() } },
          status: "dead_letter",
          responseStatus: i === 4 ? 503 : null,
          lastError: i === 5 ? "connect ECONNREFUSED 100%" : null,
        })),
      )
      .returning();
    const input = { caller, workspaceId: fx.workspaceId, endpointId: hook.id };
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await searchWebhookDeliveries({ ...input, limit: 3, cursor });
      seen.push(...page.rows.map((d) => d.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen.sort()).toEqual(rows.map((d) => d.id).sort());

    const found = async (query: { search?: string; event?: string }) =>
      (await searchWebhookDeliveries({ ...input, ...query })).rows.map((d) => d.id);
    const payload = rows[2]!.payload as { eventId: string; aggregate: { id: string } };
    expect(await found({ search: rows[1]!.id })).toEqual([rows[1]!.id]);
    expect(await found({ search: payload.eventId })).toEqual([rows[2]!.id]);
    expect(await found({ search: payload.aggregate.id })).toEqual([rows[2]!.id]);
    expect(await found({ search: "503" })).toEqual([rows[4]!.id]);
    expect(await found({ search: "refused 100%" })).toEqual([rows[5]!.id]);
    expect(await found({ search: "%_%" })).toEqual([]);
    expect(await found({ event: "application.owner_changed" })).toEqual([rows[3]!.id]);
    await expect(searchWebhookDeliveries({ ...input, cursor: "bm9wZQ" })).rejects.toMatchObject({ code: "bad_request" });
  });

  it("keeps the SSRF rules for tests, replays and resumed queues", async () => {
    const hook = await endpoint();
    const delivery = await row(hook.id, { status: "dead_letter" });
    net.strict = true;
    try {
      const replay = await replayWebhookDelivery({ caller, workspaceId: fx.workspaceId, endpointId: hook.id, deliveryId: delivery.id });
      await sendDue();
      await vi.waitFor(async () => {
        const after = (await log(hook.id)).find((d) => d.id === replay.id)!;
        expect(after.attempts).toBe(1);
        expect(after.status).toBe("failed");
      });
      const ping = await row(hook.id, { event: "webhook.test", payload: {} });
      await dispatchDueWebhooks(1, [ping.id], { includePaused: true });
      expect(received).toEqual([]);
    } finally {
      net.strict = false;
    }
  });
});
