import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import { db, emailOutbox } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

import { MAX_DELIVERY_ATTEMPTS, retryDelayMinutes } from "./backoff";
import { processEmailOutbox } from "./outbox-processor";

// Real SQL for claim, reclaim and the attempt cap. The payloads deliberately
// fail before any provider call (no candidate email), so these tests exercise
// only the outbox bookkeeping.

async function insertRow(
  workspaceId: string,
  overrides: Partial<typeof emailOutbox.$inferInsert> = {},
) {
  const [row] = await db
    .insert(emailOutbox)
    .values({
      workspaceId,
      kind: "pipeline.stage",
      payload: { jobTitle: "Engineer", stageName: "Interview" },
      dedupeKey: `test-${crypto.randomUUID()}`,
      ...overrides,
    })
    .returning({ id: emailOutbox.id });
  return row.id;
}

async function readRow(id: string) {
  const [row] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, id)).limit(1);
  return row;
}

async function makeDue(id: string) {
  await db
    .update(emailOutbox)
    .set({ nextRetryAt: new Date(Date.now() - 1_000) })
    .where(eq(emailOutbox.id, id));
}

describe.skipIf(!runPipelineIntegration)("email outbox claim accounting", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  it("counts every claim, so a failing row walks up to the cap and ends failed", async () => {
    const id = await insertRow(fx.workspaceId);

    await processEmailOutbox({ ids: [id], workspaceId: fx.workspaceId });
    let row = await readRow(id);
    expect(row).toMatchObject({ attempts: 1, status: "pending" });
    expect(row.nextRetryAt).not.toBeNull();
    expect(row.lastError).toMatch(/candidate/i);

    for (let attempt = 2; attempt <= MAX_DELIVERY_ATTEMPTS; attempt += 1) {
      await makeDue(id);
      await processEmailOutbox({ ids: [id], workspaceId: fx.workspaceId });
      row = await readRow(id);
      expect(row.attempts).toBe(attempt);
    }
    expect(row).toMatchObject({ status: "failed", nextRetryAt: null });
    expect(row.lastError).toMatch(/candidate/i);

    await makeDue(id);
    await processEmailOutbox({ ids: [id], workspaceId: fx.workspaceId });
    expect((await readRow(id)).attempts).toBe(MAX_DELIVERY_ATTEMPTS);
  });

  it("waits longer after each failure, up to hours", async () => {
    const id = await insertRow(fx.workspaceId);
    for (let attempt = 1; attempt < MAX_DELIVERY_ATTEMPTS; attempt += 1) {
      await makeDue(id);
      const before = Date.now();
      await processEmailOutbox({ ids: [id], workspaceId: fx.workspaceId });
      const row = await readRow(id);
      const waitedMinutes = (row.nextRetryAt!.getTime() - before) / 60_000;
      const expected = retryDelayMinutes(attempt)!;
      expect(waitedMinutes).toBeGreaterThan(expected - 1);
      expect(waitedMinutes).toBeLessThan(expected + 1);
    }
  });

  it("holds a deferred row until its send time and then sends it like any other", async () => {
    const id = await insertRow(fx.workspaceId, { sendAt: new Date(Date.now() + 60 * 60_000) });

    const early = await processEmailOutbox({ ids: [id], workspaceId: fx.workspaceId });
    expect(early.processed).toBe(0);
    expect(await readRow(id)).toMatchObject({ status: "pending", attempts: 0 });

    await db.update(emailOutbox).set({ sendAt: new Date(Date.now() - 1_000) }).where(eq(emailOutbox.id, id));
    const due = await processEmailOutbox({ ids: [id], workspaceId: fx.workspaceId });
    expect(due.processed).toBe(1);
    expect((await readRow(id)).attempts).toBe(1);
  });

  it("reclaims a stalled lock while attempts remain, and counts the reclaim", async () => {
    const id = await insertRow(fx.workspaceId, {
      status: "processing",
      attempts: 1,
      lockedAt: new Date(Date.now() - 10 * 60_000),
      lockedBy: "dead-worker",
    });

    await processEmailOutbox({ ids: [id], workspaceId: fx.workspaceId });

    const row = await readRow(id);
    expect(row.attempts).toBe(2);
    expect(row.lockedBy).toBeNull();
    expect(row.status).toBe("pending");
  });

  it("ends a poison row that stalled after the last attempt as failed with an error, instead of looping", async () => {
    const id = await insertRow(fx.workspaceId, {
      status: "processing",
      attempts: MAX_DELIVERY_ATTEMPTS,
      lockedAt: new Date(Date.now() - 10 * 60_000),
      lockedBy: "dead-worker",
    });

    const result = await processEmailOutbox({ ids: [id], workspaceId: fx.workspaceId });

    expect(result.processed).toBe(0);
    const row = await readRow(id);
    expect(row).toMatchObject({ status: "failed", attempts: MAX_DELIVERY_ATTEMPTS, nextRetryAt: null, lockedBy: null });
    expect(row.lastError).toMatch(new RegExp(`did not finish after ${MAX_DELIVERY_ATTEMPTS} attempts`));
  });

  it("never claims a cancelled row", async () => {
    const id = await insertRow(fx.workspaceId, { status: "cancelled" });

    const result = await processEmailOutbox({ ids: [id], workspaceId: fx.workspaceId });

    expect(result.processed).toBe(0);
    expect(await readRow(id)).toMatchObject({ status: "cancelled", attempts: 0 });
  });

  it("does not claim a row whose retry window has not opened yet", async () => {
    const id = await insertRow(fx.workspaceId, {
      nextRetryAt: new Date(Date.now() + 60 * 60_000),
    });

    const result = await processEmailOutbox({ ids: [id], workspaceId: fx.workspaceId });

    expect(result.processed).toBe(0);
    expect((await readRow(id)).attempts).toBe(0);
  });
});
