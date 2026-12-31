import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { db, domainEventOutbox, member, workflowDefinitions, workflowRuns } from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

import { dispatchWorkflowEventsFromOutbox } from "./dispatch";
import { CHAIN_RUN_LIMIT, EVENT_PAYLOAD_UNREADABLE, MAX_CHAIN_RUNS, PARENT_RUN_MISSING } from "./refusals";

vi.mock("server-only", () => ({}));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));
// Runs are only looked at, never executed.
vi.mock("./engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engine")>()),
  runWorkflow: vi.fn(async () => {}),
}));

const EVENT = "application.stage_changed";

describe.skipIf(!runPipelineIntegration)("events that cannot be dispatched", { timeout: 60_000 }, () => {
  let bad: PipelineFixture;
  let good: PipelineFixture;

  async function workspace() {
    const fx = await createPipelineFixture();
    await db.insert(member).values({
      id: `member-${fx.userId}`,
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "owner",
      createdAt: new Date(),
    });
    const [workflow] = await db
      .insert(workflowDefinitions)
      .values({
        workspaceId: fx.workspaceId,
        name: "Tag",
        triggerEvent: EVENT,
        trigger: { event: EVENT },
        conditions: [],
        actions: [{ type: "add_tag", config: { label: "ran" }, continueOnError: false }],
        createdById: fx.userId,
        engineVersion: 1,
        status: "published",
        enabled: true,
        publishedAt: new Date(Date.now() - 30 * 86_400_000),
        createdAt: new Date(Date.now() - 30 * 86_400_000),
      })
      .returning();
    return Object.assign(fx, { workflowId: workflow!.id });
  }
  let badWorkflow: string;
  let goodWorkflow: string;

  beforeEach(async () => {
    const a = await workspace();
    const b = await workspace();
    [bad, good, badWorkflow, goodWorkflow] = [a, b, a.workflowId, b.workflowId];
  });
  afterEach(async () => {
    await bad.cleanup();
    await good.cleanup();
  });

  async function events(
    fx: PipelineFixture,
    count: number,
    values: { ageMs: number; parent?: string; attempts?: number; error?: string },
  ) {
    const at = Date.now() - values.ageMs;
    await db.insert(domainEventOutbox).values(
      Array.from({ length: count }, (_, index) => ({
        workspaceId: fx.workspaceId,
        eventId: randomUUID(),
        eventName: EVENT,
        eventVersion: 1,
        schemaVersion: 1,
        aggregateType: "application",
        payload: { application: { id: randomUUID(), candidateId: randomUUID(), jobId: fx.jobId } },
        publishedAt: new Date(),
        createdAt: new Date(at + index),
        automationParentRunId: values.parent ?? null,
        automationAttempts: values.attempts ?? 0,
        automationLastError: values.error ?? null,
      })),
    );
  }
  const pending = (fx: PipelineFixture) =>
    db
      .select({ attempts: domainEventOutbox.automationAttempts })
      .from(domainEventOutbox)
      .where(and(eq(domainEventOutbox.workspaceId, fx.workspaceId), isNull(domainEventOutbox.automationsDispatchedAt)));
  const runs = (fx: PipelineFixture) =>
    db
      .select({ error: workflowRuns.error, status: workflowRuns.status })
      .from(workflowRuns)
      .where(eq(workflowRuns.workspaceId, fx.workspaceId));

  it("one workspace's failing events do not hold back another's", async () => {
    await events(bad, 100, { ageMs: 5 * 60_000, parent: randomUUID() });
    await events(good, 1, { ageMs: 1_000 });

    await dispatchWorkflowEventsFromOutbox(100);
    expect(await runs(good)).toHaveLength(1);
    expect(await pending(good)).toHaveLength(0);

    // The failed ones now wait, and the one that did not fit goes next. The
    // batch is large because other suites leave events in the same database.
    await dispatchWorkflowEventsFromOutbox(10_000);
    const left = await pending(bad);
    expect(left).toHaveLength(100);
    // Another suite's dispatcher may try them too: what matters is that each has been.
    expect(left.filter((row) => row.attempts === 0)).toEqual([]);
    expect(await runs(bad)).toEqual([]);
  });

  it("ends events whose parent run is gone, and says so once", async () => {
    // As an older release left them: tried for days, with no time to try again.
    await events(bad, 100, {
      ageMs: 86_400_000,
      parent: randomUUID(),
      attempts: 5_000,
      error: "Workflow dispatch failed; will retry.",
    });
    await events(good, 1, { ageMs: 1_000 });

    await dispatchWorkflowEventsFromOutbox(100);
    expect(await runs(good)).toHaveLength(1);
    await dispatchWorkflowEventsFromOutbox(10_000);
    expect(await pending(bad)).toEqual([]);
    expect(await runs(bad)).toEqual([{ status: "failed", error: PARENT_RUN_MISSING }]);
  });

  async function chain(fx: PipelineFixture, workflowId: string, length: number, ageMs = 0) {
    const root = randomUUID();
    const rows = Array.from({ length }, (_, index) => ({
      id: index === 0 ? root : randomUUID(),
      workspaceId: fx.workspaceId,
      workflowId,
      triggerEvent: "candidate.created",
      status: "succeeded" as const,
      rootRunId: root,
      lineageDepth: Math.min(index, 3),
      startedAt: new Date(Date.now() - ageMs),
    }));
    await db.insert(workflowRuns).values(rows);
    return rows.at(-1)!.id;
  }

  it("stops a chain at its limit and says why", async () => {
    const parent = await chain(bad, badWorkflow, MAX_CHAIN_RUNS);
    await events(bad, 2, { ageMs: 1_000, parent });
    await dispatchWorkflowEventsFromOutbox(100);
    const refused = (await runs(bad)).filter((run) => run.status !== "succeeded");
    expect(refused).toEqual([{ status: "failed", error: CHAIN_RUN_LIMIT }]);
    expect(await pending(bad)).toEqual([]);
  });

  it("lets a shorter chain go on", async () => {
    const parent = await chain(good, goodWorkflow, MAX_CHAIN_RUNS - 1);
    await events(good, 1, { ageMs: 1_000, parent });
    await dispatchWorkflowEventsFromOutbox(100);
    const all = await runs(good);
    expect(all).toHaveLength(MAX_CHAIN_RUNS);
    expect(all.some((run) => run.error === CHAIN_RUN_LIMIT)).toBe(false);
  });

  it("counts only the last day of a chain that lives long", async () => {
    const parent = await chain(good, goodWorkflow, MAX_CHAIN_RUNS, 25 * 60 * 60_000);
    await events(good, 1, { ageMs: 1_000, parent });
    await dispatchWorkflowEventsFromOutbox(100);
    const all = await runs(good);
    expect(all).toHaveLength(MAX_CHAIN_RUNS + 1);
    expect(all.some((run) => run.error === CHAIN_RUN_LIMIT)).toBe(false);
  });

  it("ends an event whose data cannot be processed, and says so", async () => {
    // Written as text: turning this into JSON here would overflow the stack of
    // this process first, at a depth that depends on the machine.
    const depth = 5_000;
    const nested = `${'{"nested":'.repeat(depth)}"bottom"${"}".repeat(depth)}`;
    const subject = JSON.stringify({ id: randomUUID(), jobId: bad.jobId });
    await db.insert(domainEventOutbox).values({
      workspaceId: bad.workspaceId,
      eventId: randomUUID(),
      eventName: EVENT,
      eventVersion: 1,
      schemaVersion: 1,
      aggregateType: "application",
      payload: sql`${`{"application":${subject},"nested":${nested}}`}::text::jsonb`,
      publishedAt: new Date(),
    });
    await dispatchWorkflowEventsFromOutbox(10_000);
    expect(await pending(bad)).toEqual([]);
    expect(await runs(bad)).toEqual([{ status: "failed", error: EVENT_PAYLOAD_UNREADABLE }]);
  });
});
