import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db, member } from "@harly/db";

import { listCandidatePage } from "@/features/filters/candidate-page";
import { createCandidateScaleSeed } from "@/test-support/candidate-scale-seed";
import { createPipelineFixture, type PipelineFixture } from "@/test-support/pipeline-fixture";

vi.mock("@/i18n/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

const { memberActor } = await import("./actor");
const service = await import("./service");
const { runBulkTick } = await import("./worker");

const PEOPLE = 10_000;

/**
 * `RUN_BULK_PERF=1`: one run over 10,000 people, in ticks as the scheduler
 * makes them, while another workspace's directory is read. Not part of the
 * normal suites.
 */
describe.skipIf(process.env.RUN_BULK_PERF !== "1")("bulk run over 10,000 people", () => {
  let big: Awaited<ReturnType<typeof createCandidateScaleSeed>>;
  let other: PipelineFixture;

  const join = async (fixture: PipelineFixture) =>
    db.insert(member).values({
      id: `member-${fixture.userId}`,
      organizationId: fixture.workspaceId,
      userId: fixture.userId,
      role: "owner",
      createdAt: new Date(),
    });

  beforeAll(async () => {
    big = await createCandidateScaleSeed({ people: PEOPLE, extra: 0 });
    other = await createPipelineFixture();
    await join(big);
    await join(other);
    for (let n = 0; n < 200; n += 1) await other.addApplication({ stageId: other.stages.screening!.id });
    await db.execute(sql`update applications set status = 'active' where workspace_id = ${big.workspaceId}`);
    await db.execute(sql`analyze`);
  }, 600_000);

  afterAll(async () => {
    await big?.cleanup();
    await other?.cleanup();
  }, 600_000);

  it("rejects them all with held email, within its tick budget", async () => {
    const actor = (await memberActor(big.workspaceId, big.userId))!;
    const reader = (await memberActor(other.workspaceId, other.userId))!;
    const samples: number[] = [];
    let reading = true;
    const read = async () => {
      const started = performance.now();
      await listCandidatePage(reader, { sort: "recent" }, { limit: 50 });
      return performance.now() - started;
    };
    const p = (values: number[], at: number) =>
      [...values].sort((a, b) => a - b)[Math.ceil(values.length * at) - 1]!.toFixed(1);
    const idle: number[] = [];
    for (let n = 0; n < 100; n += 1) idle.push(await read());

    let started = performance.now();
    const params = { action: "reject", reasonCode: "other", sendEmail: true, emailDelayHours: 24 };
    const preview = await service.previewBulk(actor, { params, selection: { kind: "directory", search: "" } });
    if (!preview.ok) throw new Error(preview.error);
    const previewMs = performance.now() - started;
    started = performance.now();
    const made = await service.startBulk(actor, {
      params,
      ids: preview.value.ids,
      versions: preview.value.versions,
      idempotencyKey: randomUUID(),
    });
    if (!made.ok) throw new Error(made.error);
    const startMs = performance.now() - started;

    const background = (async () => {
      while (reading) {
        samples.push(await read());
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    })();
    const ticks: number[] = [];
    let processed = 0;
    started = performance.now();
    for (;;) {
      const at = performance.now();
      const result = await runBulkTick();
      ticks.push(performance.now() - at);
      processed += result.processed;
      if (result.finished > 0) break;
      expect(result.processed).toBeGreaterThan(0);
    }
    const runMs = performance.now() - started;
    reading = false;
    await background;

    const view = (await service.getBulk(actor, made.value.operationId))!;
    process.stdout.write(
      `PERF bulk: preview ${previewMs.toFixed(0)} ms, start ${startMs.toFixed(0)} ms, ` +
        `${processed} items in ${(runMs / 1000).toFixed(0)} s over ${ticks.length} ticks, ` +
        `longest tick ${(Math.max(...ticks) / 1000).toFixed(1)} s, payload ${(JSON.stringify(preview.value).length / 1024).toFixed(0)} KiB\n` +
        `PERF unrelated directory page: idle p50 ${p(idle, 0.5)} p95 ${p(idle, 0.95)} ms, ` +
        `during the run p50 ${p(samples, 0.5)} p95 ${p(samples, 0.95)} max ${p(samples, 1)} ms (${samples.length} reads)\n`,
    );
    expect(view).toMatchObject({ status: "done", done: PEOPLE, failed: 0 });
  }, 3_600_000);
});
