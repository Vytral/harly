import { randomUUID } from "node:crypto";

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray, sql } from "drizzle-orm";

import {
  applicationStageHistory,
  applications,
  candidateTags,
  candidates,
  db,
  documentRequestPackages,
  domainEventOutbox,
  interviewFeedbackRequests,
  interviews,
  jobStages,
  jobs,
  member,
  offers,
  tasks,
  user,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowRunBuckets,
  workflowRuns,
  workflowTriggerLog,
  workspaceSettings,
} from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));
// Runs queued by dispatch are picked up by the tests, never in the background.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => {},
}));

import { createImportRun } from "@/features/imports/service";
import { tickImports } from "@/features/imports/worker";
import type { WorkspaceSearchActor } from "@/features/search/scope";

import { pauseWorkflow, resumeWorkflow, setWorkspaceAutomationEnabled } from "../data";
import { semanticGraphHash } from "../definition/hash";
import { legacyToGraph } from "../definition/legacy-adapter";
import type { WorkflowGraphV2 } from "../definition/schema-v2";
import { approveDraft, createWorkflowWithDraft, publishDraft, requestDraftApproval, saveWorkflowDraft } from "../definition/service";
import { dispatchDueWorkflowRuns, dispatchWorkflowEvent } from "../dispatch";
import { runWorkflowV2 } from "../runtime/worker";
import type { WorkflowEvent } from "../schema";
import { parseRunAgain, RUN_AGAIN_KEY, THRESHOLD_KEY } from "./config";
import { previewTimeTrigger } from "./preview";
import { scanTimeTriggers } from "./scan";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms);
const later = (ms: number) => new Date(Date.now() + ms);

describe.skipIf(!runPipelineIntegration)("time triggers (database)", () => {
  const fixtures: PipelineFixture[] = [];

  async function workspace() {
    const fx = await createPipelineFixture();
    fixtures.push(fx);
    await db.insert(member).values({
      id: `member-${fx.userId}`,
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "owner",
      createdAt: new Date(),
    });
    return fx;
  }

  afterEach(async () => {
    const ids = fixtures.map((fx) => fx.workspaceId);
    if (!ids.length) return;
    await db.update(workflowDefinitions).set({ enabled: false }).where(inArray(workflowDefinitions.workspaceId, ids));
    // The due queue is shared by every workspace.
    await db.delete(workflowRuns).where(inArray(workflowRuns.workspaceId, ids));
  });
  afterAll(async () => {
    for (const fx of fixtures) await fx.cleanup();
  });

  /** A published workflow that tags the candidate, listening since `since`. */
  async function publish(
    fx: PipelineFixture,
    event: WorkflowEvent,
    filter: Record<string, string>,
    options: { since?: Date; maxRunsPerMinute?: number } = {},
  ) {
    const since = options.since ?? ago(30 * DAY);
    const trigger = { event, filter };
    const recipe = { trigger, conditions: [], actions: [{ type: "add_tag", config: { label: "timed" } }] };
    const graph: WorkflowGraphV2 = {
      schemaVersion: 2,
      entryNodeId: "trigger",
      nodes: [
        { id: "trigger", type: "trigger", event, filter },
        { id: "tag", type: "action", actionType: "add_tag", toolVersion: 1, failurePolicy: "stop", input: { label: { kind: "literal", value: "timed" } } },
        { id: "done", type: "end", result: "completed" },
      ],
      edges: [
        { id: "a", source: "trigger", port: "next", target: "tag" },
        { id: "b", source: "tag", port: "success", target: "done" },
      ],
    };
    const [workflow] = await db
      .insert(workflowDefinitions)
      .values({
        workspaceId: fx.workspaceId,
        name: `On ${event}`,
        triggerEvent: event,
        createdById: fx.userId,
        engineVersion: 2,
        maxRunsPerMinute: options.maxRunsPerMinute ?? 10_000,
        publishedAt: since,
        timeActivatedAt: since,
        nextScanAt: since,
        reentryPolicy: parseRunAgain(filter[RUN_AGAIN_KEY]),
        ...recipe,
      })
      .returning();
    const [version] = await db
      .insert(workflowDefinitionVersions)
      .values({
        workspaceId: fx.workspaceId,
        workflowId: workflow!.id,
        name: workflow!.name,
        version: 1,
        schemaVersion: 2,
        graph,
        contentHash: semanticGraphHash(graph),
        publishedAt: since,
        createdById: fx.userId,
        triggerEvent: event,
        ...recipe,
      })
      .returning();
    await db.update(workflowDefinitions).set({ publishedVersionId: version!.id }).where(eq(workflowDefinitions.id, workflow!.id));
    return workflow!.id;
  }

  /** An application that entered its stage at `enteredAt`. */
  async function idle(fx: PipelineFixture, enteredAt: Date, stage = fx.stages.screening!.id) {
    const target = await fx.addApplication({ stageId: stage });
    await db.update(applicationStageHistory).set({ createdAt: enteredAt }).where(eq(applicationStageHistory.applicationId, target.applicationId));
    await db.update(applications).set({ createdAt: enteredAt, appliedAt: enteredAt }).where(eq(applications.id, target.applicationId));
    return target;
  }

  async function move(fx: PipelineFixture, applicationId: string, stageId: string, when?: Date) {
    await db.update(applications).set({ currentStageId: stageId }).where(eq(applications.id, applicationId));
    await db.insert(applicationStageHistory).values({ workspaceId: fx.workspaceId, applicationId, toStageId: stageId, ...(when ? { createdAt: when } : {}) });
  }

  const runsOf = (workflowId: string) =>
    db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, workflowId)).orderBy(asc(workflowRuns.createdAt));
  const applicationsOf = async (workflowId: string) => (await runsOf(workflowId)).map((run) => run.applicationId).sort();

  /** Every due time workflow, whatever it was last scanned at. */
  async function scan(now?: Date) {
    await db.execute(sql`update workflow_definitions set next_scan_at = ${ago(400 * DAY).toISOString()}::timestamptz where next_scan_at is not null`);
    return scanTimeTriggers({ now, budgetMs: 60_000 });
  }

  const idle5 = { [THRESHOLD_KEY]: "5d" };

  it("acts only on what comes due after publication, once per stay", async () => {
    const fx = await workspace();
    const backlog = await idle(fx, ago(60 * DAY));
    const fresh = await idle(fx, ago(6 * DAY));
    const young = await idle(fx, ago(DAY));
    const workflowId = await publish(fx, "application.stage_idle", idle5, { since: ago(3 * DAY) });

    await scan();
    expect(await applicationsOf(workflowId)).toEqual([fresh.applicationId]);
    await scan();
    await scan(later(10 * DAY));
    // The young one crossed five days; the old backlog never does.
    expect(await applicationsOf(workflowId)).toEqual([fresh.applicationId, young.applicationId].sort());
    expect(await applicationsOf(workflowId)).not.toContain(backlog.applicationId);

    // Back in the stage later is another stay, and another occurrence.
    await move(fx, fresh.applicationId, fx.stages.interview!.id, ago(2 * HOUR));
    await move(fx, fresh.applicationId, fx.stages.screening!.id, ago(HOUR));
    await scan(later(5 * DAY));
    expect((await runsOf(workflowId)).filter((run) => run.applicationId === fresh.applicationId)).toHaveLength(2);
  });

  it("creates one run per occurrence when two schedulers scan at once", async () => {
    const fx = await workspace();
    for (let i = 0; i < 40; i += 1) await idle(fx, ago(6 * DAY));
    const workflowId = await publish(fx, "application.stage_idle", idle5);
    await db.execute(sql`update workflow_definitions set next_scan_at = now() - interval '1 minute' where id = ${workflowId}::uuid`);
    const now = new Date();
    await Promise.all([scanTimeTriggers({ now }), scanTimeTriggers({ now })]);
    // Even two claims of the same workflow cannot double a run.
    await Promise.all([scan(now), scan(now)]);
    const runs = await runsOf(workflowId);
    expect(runs).toHaveLength(40);
    expect(new Set(runs.map((run) => run.sourceEventId)).size).toBe(40);
  });

  it("catches up after an outage of days, not of weeks", async () => {
    const fx = await workspace();
    const threeDaysLate = await idle(fx, ago(8 * DAY));
    await idle(fx, ago(14 * DAY));
    const workflowId = await publish(fx, "application.stage_idle", idle5, { since: ago(40 * DAY) });
    await scan();
    expect(await applicationsOf(workflowId)).toEqual([threeDaysLate.applicationId]);
  });

  it("drains a bulk move of 1,000 in batches, within the per-minute limit, losing none", async () => {
    const fx = await workspace();
    const moved = ago(6 * DAY);
    const people = await db
      .insert(candidates)
      .values(Array.from({ length: 1000 }, (_, i) => ({ workspaceId: fx.workspaceId, firstName: "Bulk", lastName: String(i), email: `bulk-${randomUUID()}@example.test` })))
      .returning({ id: candidates.id });
    const rows = await db
      .insert(applications)
      .values(people.map((person) => ({ workspaceId: fx.workspaceId, candidateId: person.id, jobId: fx.jobId, currentStageId: fx.stages.screening!.id, createdAt: moved })))
      .returning({ id: applications.id });
    await db.insert(applicationStageHistory).values(rows.map((row) => ({ workspaceId: fx.workspaceId, applicationId: row.id, toStageId: fx.stages.screening!.id, createdAt: moved })));
    const workflowId = await publish(fx, "application.stage_idle", idle5, { maxRunsPerMinute: 20 });

    const now = new Date();
    await db.execute(sql`update workflow_definitions set next_scan_at = ${ago(DAY).toISOString()}::timestamptz where id = ${workflowId}::uuid`);
    // One tick takes one batch; the workflow stays due for the next.
    expect((await scanTimeTriggers({ now })).runsCreated).toBe(200);
    for (let tick = 0; tick < 4; tick += 1) await scanTimeTriggers({ now });
    expect(await runsOf(workflowId)).toHaveLength(1000);

    await dispatchDueWorkflowRuns(50);
    const bucket = await db.select().from(workflowRunBuckets).where(eq(workflowRunBuckets.workflowId, workflowId));
    expect(Math.max(...bucket.map((row) => row.reserved))).toBe(20);
    // Buckets are clock minutes: a drain that crosses into the next one gets its allowance too.
    const allowed = bucket.reduce((sum, row) => sum + row.reserved, 0);
    const runs = await runsOf(workflowId);
    expect(runs.filter((run) => run.logicalStatus === "succeeded")).toHaveLength(allowed);
    expect(runs.filter((run) => run.logicalStatus === "queued")).toHaveLength(1000 - allowed);
    const deferred = runs.filter((run) => run.logicalStatus === "queued" && run.nextAttemptAt > now);
    const log = await db.select().from(workflowTriggerLog).where(and(eq(workflowTriggerLog.workflowId, workflowId), eq(workflowTriggerLog.reason, "deferred_quota")));
    expect(deferred.length).toBeGreaterThan(0);
    expect(log.map((row) => row.applicationId).sort()).toEqual(deferred.map((run) => run.applicationId).sort());
  }, 120_000);

  it("keeps what is due while the circuit is open", async () => {
    const fx = await workspace();
    await idle(fx, ago(6 * DAY));
    const workflowId = await publish(fx, "application.stage_idle", idle5);
    await db.update(workflowDefinitions).set({ circuitOpenUntil: later(HOUR) }).where(eq(workflowDefinitions.id, workflowId));
    // The run is dated by the database, whose clock may be ahead of this one.
    vi.useFakeTimers({ toFake: ["Date"], now: ago(60_000) });
    try {
      await scan();
      await dispatchDueWorkflowRuns(50);
    } finally {
      vi.useRealTimers();
    }
    const [run] = await runsOf(workflowId);
    expect(run!.logicalStatus).toBe("queued");
    expect(run!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 30 * 60_000);
  });

  it("measures days as 24 hours across a clock change, whatever the time zone", async () => {
    const fx = await workspace();
    await db.insert(workspaceSettings).values({ organizationId: fx.workspaceId, timezone: "Europe/Madrid" }).onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { timezone: "Europe/Madrid" } });
    // Spain leaves summer time on 2026-10-25.
    const entered = new Date("2026-10-24T12:00:00Z");
    const target = await idle(fx, entered);
    const workflowId = await publish(fx, "application.stage_idle", { [THRESHOLD_KEY]: "2d", [RUN_AGAIN_KEY]: "once" }, { since: new Date("2026-10-01T00:00:00Z") });
    await scan(new Date("2026-10-26T11:59:00Z"));
    expect(await runsOf(workflowId)).toHaveLength(0);
    await scan(new Date("2026-10-26T12:00:00Z"));
    expect(await applicationsOf(workflowId)).toEqual([target.applicationId]);
  });

  it("does nothing when the candidate left the stage before the run started", async () => {
    const fx = await workspace();
    const leaves = await idle(fx, ago(6 * DAY));
    const stays = await idle(fx, ago(6 * DAY));
    const workflowId = await publish(fx, "application.stage_idle", idle5);
    await scan();
    await move(fx, leaves.applicationId, fx.stages.interview!.id);
    const runs = await runsOf(workflowId);
    for (const run of runs) await runWorkflowV2(run.id);
    const after = await runsOf(workflowId);
    expect(after.find((run) => run.applicationId === leaves.applicationId)).toMatchObject({ logicalStatus: "stopped", error: "OCCURRENCE_GONE" });
    expect(after.find((run) => run.applicationId === stays.applicationId)!.logicalStatus).toBe("succeeded");
    const tags = await db.select().from(candidateTags).where(eq(candidateTags.workspaceId, fx.workspaceId));
    expect(tags.map((tag) => tag.candidateId)).toEqual([stays.candidateId]);
  });

  it("never matches rejected, held, closed, erased, merged or deleted records", async () => {
    const fx = await workspace();
    const active = await idle(fx, ago(6 * DAY));
    const rejected = await idle(fx, ago(6 * DAY));
    await db.update(applications).set({ status: "rejected", rejectedAt: new Date() }).where(eq(applications.id, rejected.applicationId));
    for (const patch of [{ anonymizedAt: new Date() }, { deletedAt: new Date() }, { mergedIntoId: active.candidateId }]) {
      const person = await idle(fx, ago(6 * DAY));
      await db.update(candidates).set(patch).where(eq(candidates.id, person.candidateId));
    }
    const closed = await fx.addJob();
    const elsewhere = await fx.addApplication({ stageId: closed.stages.screening!.id, jobId: closed.jobId });
    await db.update(applicationStageHistory).set({ createdAt: ago(6 * DAY) }).where(eq(applicationStageHistory.applicationId, elsewhere.applicationId));
    await db.update(jobs).set({ status: "closed" }).where(eq(jobs.id, closed.jobId));
    const workflowId = await publish(fx, "application.stage_idle", idle5);
    await scan();
    expect(await applicationsOf(workflowId)).toEqual([active.applicationId]);
  });

  it("narrows by stage and stored stage kind, and follows each stage's time limit", async () => {
    const fx = await workspace();
    await db.update(jobStages).set({ slaDays: 3, name: "Renamed", updatedAt: ago(60 * DAY) }).where(eq(jobStages.id, fx.stages.screening!.id));
    await db.update(jobStages).set({ slaDays: 20, updatedAt: ago(60 * DAY) }).where(eq(jobStages.id, fx.stages.interview!.id));
    const overLimit = await idle(fx, ago(4 * DAY));
    const within = await idle(fx, ago(4 * DAY), fx.stages.interview!.id);
    const bySla = await publish(fx, "application.stage_idle", { [THRESHOLD_KEY]: "sla" });
    const byKind = await publish(fx, "application.stage_idle", { [THRESHOLD_KEY]: "3d", stageKind: "interview" });
    const byStage = await publish(fx, "application.stage_idle", { [THRESHOLD_KEY]: "3d", stageId: fx.stages.screening!.id });
    await scan();
    expect(await applicationsOf(bySla)).toEqual([overLimit.applicationId]);
    expect(await applicationsOf(byKind)).toEqual([within.applicationId]);
    expect(await applicationsOf(byStage)).toEqual([overLimit.applicationId]);
  });

  it("does not make older stays due when a stage's time limit is shortened", async () => {
    const fx = await workspace();
    await db.update(jobStages).set({ updatedAt: ago(60 * DAY) }).where(eq(jobStages.jobId, fx.jobId));
    await idle(fx, ago(9 * DAY));
    const workflowId = await publish(fx, "application.stage_idle", { [THRESHOLD_KEY]: "sla" });
    await db.update(jobStages).set({ slaDays: 5, updatedAt: new Date() }).where(eq(jobStages.id, fx.stages.screening!.id));
    await scan();
    expect(await runsOf(workflowId)).toHaveLength(0);
  });

  it("does not replay what came due while the workflow or the workspace was paused", async () => {
    const fx = await workspace();
    await idle(fx, ago(6 * DAY));
    const workflowId = await publish(fx, "application.stage_idle", idle5);
    await pauseWorkflow({ workspaceId: fx.workspaceId, id: workflowId });
    await scan();
    await resumeWorkflow({ workspaceId: fx.workspaceId, id: workflowId });
    await scan(later(1_000));
    expect(await runsOf(workflowId)).toHaveLength(0);

    const next = await idle(fx, ago(5 * DAY - 2_000));
    await setWorkspaceAutomationEnabled({ workspaceId: fx.workspaceId, actorId: fx.userId, enabled: false, reason: "test" });
    await scan(later(10_000));
    expect(await runsOf(workflowId)).toHaveLength(0);
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    await setWorkspaceAutomationEnabled({ workspaceId: fx.workspaceId, actorId: fx.userId, enabled: true, reason: "test" });
    await scan(later(1_000));
    expect((await applicationsOf(workflowId)).includes(next.applicationId)).toBe(false);
  });

  describe("run again", () => {
    async function twoStays(rule: string) {
      const fx = await workspace();
      const target = await idle(fx, ago(8 * DAY));
      const workflowId = await publish(fx, "application.stage_idle", { [THRESHOLD_KEY]: "1d", ...(rule ? { [RUN_AGAIN_KEY]: rule } : {}) });
      await scan(ago(2 * DAY));
      await move(fx, target.applicationId, fx.stages.interview!.id, ago(36 * HOUR));
      await scan();
      return { fx, target, workflowId };
    }

    it.each([
      ["", 2],
      ["once", 1],
      ["stage", 2],
      ["7d", 1],
      ["1d", 2],
    ])("rule %j allows %i runs over two stays", async (rule, expected) => {
      const { workflowId } = await twoStays(rule);
      await scan();
      expect(await runsOf(workflowId)).toHaveLength(expected);
      if (expected === 1) {
        const log = await db.select().from(workflowTriggerLog).where(eq(workflowTriggerLog.workflowId, workflowId));
        expect(log.map((row) => row.reason)).toEqual(["reentry"]);
      }
    });

    it("applies to events too, once per stay", async () => {
      const fx = await workspace();
      const target = await idle(fx, ago(DAY));
      const workflowId = await publish(fx, "application.stage_changed", { [RUN_AGAIN_KEY]: "stage" });
      const emit = () =>
        dispatchWorkflowEvent(fx.workspaceId, "application.stage_changed", { application: { id: target.applicationId, candidateId: target.candidateId, jobId: fx.jobId } }, { sourceEventId: randomUUID() });
      await emit();
      await db.update(workflowRuns).set({ status: "succeeded" }).where(eq(workflowRuns.workflowId, workflowId));
      await emit();
      expect(await runsOf(workflowId)).toHaveLength(1);
      await move(fx, target.applicationId, fx.stages.interview!.id);
      await emit();
      expect(await runsOf(workflowId)).toHaveLength(2);
    });
  });

  describe("events and publication", () => {
    async function emitted(fx: PipelineFixture, target: { applicationId: string; candidateId: string }, createdAt: Date) {
      const eventId = randomUUID();
      const payload = { application: { id: target.applicationId, candidateId: target.candidateId, jobId: fx.jobId }, toStageId: fx.stages.screening!.id };
      await db.insert(domainEventOutbox).values({ eventId, workspaceId: fx.workspaceId, eventName: "application.stage_changed", aggregateType: "application", aggregateId: target.applicationId, eventVersion: 1, schemaVersion: 1, payload, createdAt });
      return () => dispatchWorkflowEvent(fx.workspaceId, "application.stage_changed", payload, { sourceEventId: eventId });
    }
    const spent = async (workflowId: string) =>
      (await db.select().from(workflowRunBuckets).where(eq(workflowRunBuckets.workflowId, workflowId))).reduce((sum, row) => sum + row.reserved, 0);

    it("skips events from before the workflow listened, and keeps retries of later ones", async () => {
      const fx = await workspace();
      const target = await fx.addApplication({ stageId: fx.stages.screening!.id });
      const workflowId = await publish(fx, "application.stage_changed", {}, { since: ago(HOUR) });
      const old = await emitted(fx, target, ago(3 * DAY));
      expect(await old()).toBe(true);
      expect(await runsOf(workflowId)).toHaveLength(0);
      const recent = await emitted(fx, target, ago(10 * 60_000));
      // Republished with the same trigger after the event: its retry still runs.
      await db.update(workflowDefinitions).set({ publishedAt: new Date() }).where(eq(workflowDefinitions.id, workflowId));
      await recent();
      expect(await runsOf(workflowId)).toHaveLength(1);
    });

    it("spends no per-minute quota on an event that already has its run", async () => {
      const fx = await workspace();
      const target = await fx.addApplication({ stageId: fx.stages.screening!.id });
      const workflowId = await publish(fx, "application.stage_changed", {});
      const redeliver = await emitted(fx, target, new Date());
      await redeliver();
      // Finished, so the loop guard does not stand in the way of a redelivery.
      await db.update(workflowRuns).set({ status: "succeeded" }).where(eq(workflowRuns.workflowId, workflowId));
      await redeliver();
      await Promise.all([redeliver(), redeliver()]);
      expect(await runsOf(workflowId)).toHaveLength(1);
      expect(await spent(workflowId)).toBe(1);
    });
  });

  it("publishes a time trigger through approval and moves its line only when it listens to something new", async () => {
    const fx = await workspace();
    const reviewer = `reviewer-${randomUUID()}`;
    await db.insert(user).values({ id: reviewer, name: "Reviewer", email: `${reviewer}@example.test`, createdAt: new Date(), updatedAt: new Date() });
    await db.insert(member).values({ id: `member-${reviewer}`, organizationId: fx.workspaceId, userId: reviewer, role: "owner", createdAt: new Date() });
    const base = {
      name: "Stale",
      trigger: { event: "application.stage_idle" as const, filter: idle5 as Record<string, string> },
      actions: [{ type: "add_tag" as const, config: { label: "stale" }, continueOnError: false }],
    };
    const created = await createWorkflowWithDraft({ workspaceId: fx.workspaceId, createdById: fx.userId, values: { ...base, enabled: false } });
    const id = created.id;
    const row = async () => (await db.select().from(workflowDefinitions).where(eq(workflowDefinitions.id, id)))[0]!;
    let revision = 1;
    const release = async (filter: Record<string, string>) => {
      const values = { ...base, trigger: { ...base.trigger, filter } };
      const graph = legacyToGraph({ trigger: values.trigger, conditions: [], actions: values.actions });
      await saveWorkflowDraft({ workspaceId: fx.workspaceId, id, patch: values, graph, expectedRevision: revision, actorId: fx.userId });
      revision += 1;
      await requestDraftApproval({ workspaceId: fx.workspaceId, id, requesterId: fx.userId, expectedRevision: revision });
      await approveDraft({ workspaceId: fx.workspaceId, id, approverId: reviewer, expectedRevision: revision });
      await publishDraft({ workspaceId: fx.workspaceId, id, publisherId: fx.userId, expectedRevision: revision });
      return row();
    };

    const first = await release(idle5);
    expect(first.timeActivatedAt).toBeInstanceOf(Date);
    expect(first.nextScanAt).toBeInstanceOf(Date);
    expect(first.reentryPolicy).toBeNull();
    const rule = await release({ ...idle5, [RUN_AGAIN_KEY]: "once" });
    expect(rule.reentryPolicy).toEqual({ scope: "application", mode: "once" });
    expect(rule.timeActivatedAt).toEqual(first.timeActivatedAt);
    const edited = await release({ [THRESHOLD_KEY]: "10d" });
    expect(edited.timeActivatedAt!.getTime()).toBeGreaterThan(first.timeActivatedAt!.getTime());
    await expect(release({})).rejects.toThrow();
  });

  it("starts for each kind of date, and not once the record is settled", async () => {
    const fx = await workspace();
    const target = await idle(fx, ago(40 * DAY));
    const base = { workspaceId: fx.workspaceId, applicationId: target.applicationId, candidateId: target.candidateId, jobId: fx.jobId };
    const made = ago(10 * DAY);
    await db.update(applications).set({ appliedAt: ago(4 * DAY + HOUR), createdAt: ago(40 * DAY) }).where(eq(applications.id, target.applicationId));
    const [soon] = await db.insert(interviews).values({ ...base, scheduledAt: later(3 * HOUR), createdAt: made }).returning();
    const [past] = await db.insert(interviews).values({ ...base, scheduledAt: ago(5 * HOUR), durationMins: 60, createdAt: made, status: "completed" }).returning();
    await db.insert(interviews).values({ ...base, scheduledAt: ago(5 * HOUR), durationMins: 60, createdAt: made, status: "canceled" });
    await db.insert(interviewFeedbackRequests).values({ workspaceId: fx.workspaceId, interviewId: past!.id, userId: fx.userId, dueAt: ago(2 * HOUR), createdAt: made });
    await db.insert(offers).values({ ...base, title: "Offer", status: "sent", sentAt: made, expiresAt: later(DAY), createdById: fx.userId });
    await db.insert(tasks).values({ workspaceId: fx.workspaceId, applicationId: target.applicationId, title: "Call", dueDate: ago(2 * DAY), createdAt: made, ownerId: fx.userId, createdById: fx.userId });
    await db.insert(documentRequestPackages).values({ workspaceId: fx.workspaceId, applicationId: target.applicationId, candidateId: target.candidateId, dueAt: ago(2 * DAY), createdAt: made } as never);

    const cases: Array<[WorkflowEvent, string]> = [
      ["application.age_reached", "4d"],
      ["interview.starting_soon", "24h"],
      ["interview.time_passed", "2h"],
      ["interview.feedback_overdue", "0h"],
      ["offer.expiring", "2d"],
      ["task.overdue", "1d"],
      ["document_request.overdue", "1d"],
    ];
    const workflows = new Map<WorkflowEvent, string>();
    for (const [event, threshold] of cases) workflows.set(event, await publish(fx, event, { [THRESHOLD_KEY]: threshold }, { since: ago(5 * DAY) }));
    await scan();
    for (const [event] of cases) {
      const runs = await runsOf(workflows.get(event)!);
      expect(runs.map((run) => run.applicationId), event).toEqual([target.applicationId]);
    }
    expect((await runsOf(workflows.get("interview.starting_soon")!))[0]!.triggerPayload).toMatchObject({ interview: { id: soon!.id } });

    // Moving the interview makes a new occurrence and ends the old one.
    await db.update(interviews).set({ scheduledAt: later(4 * HOUR) }).where(eq(interviews.id, soon!.id));
    const [stale] = await runsOf(workflows.get("interview.starting_soon")!);
    await runWorkflowV2(stale!.id);
    await scan();
    const runs = await runsOf(workflows.get("interview.starting_soon")!);
    expect(runs).toHaveLength(2);
    expect(runs[0]!.error).toBe("OCCURRENCE_GONE");
  });

  it("stays quiet about people an import brought in without starting automations", async () => {
    const fx = await workspace();
    const actor = { workspaceId: fx.workspaceId, userId: fx.userId };
    async function importOne(email: string, triggerAutomations: boolean) {
      const values = { firstName: "Imported", lastName: "Person", email, phone: "", location: "", linkedinUrl: "", githubUrl: "", websiteUrl: "", headline: "" };
      const { runId } = await createImportRun(actor, { source: "csv", jobId: fx.jobId, rows: [{ rowNumber: 2, values }], autoStart: true, triggerAutomations });
      for (let i = 0; i < 20; i += 1) if ((await tickImports({ runId })).runs === 0) break;
      const [application] = await db
        .select({ id: applications.id })
        .from(applications)
        .innerJoin(candidates, eq(candidates.id, applications.candidateId))
        .where(and(eq(applications.workspaceId, fx.workspaceId), eq(candidates.email, email)));
      return application!.id;
    }
    const silent = await importOne(`silent-${randomUUID()}@example.test`, false);
    const loud = await importOne(`loud-${randomUUID()}@example.test`, true);
    const idleFlow = await publish(fx, "application.stage_idle", { [THRESHOLD_KEY]: "1d" });
    const ageFlow = await publish(fx, "application.age_reached", { [THRESHOLD_KEY]: "1d" });
    await scan(later(2 * DAY));
    expect(await applicationsOf(idleFlow)).toEqual([loud]);
    expect(await applicationsOf(ageFlow)).toEqual([loud]);

    // A move made in Harly is a stay like any other; the imported date is still not theirs.
    await move(fx, silent, fx.stages.interview!.id);
    await scan(later(2 * DAY));
    expect(await applicationsOf(idleFlow)).toEqual([loud, silent].sort());
    expect(await applicationsOf(ageFlow)).toEqual([loud]);
  }, 30_000);

  it("previews counts within the person's scope and creates nothing", async () => {
    const fx = await workspace();
    await idle(fx, ago(9 * DAY));
    await idle(fx, ago(3 * DAY));
    const actor = { workspaceId: fx.workspaceId, userId: fx.userId, permissions: ["candidates:view"], scope: { departments: [], regions: [], jobAccess: "all" } } as unknown as WorkspaceSearchActor;
    const trigger = { event: "application.stage_idle", filter: idle5 };
    const preview = await previewTimeTrigger(actor, trigger);
    expect(preview).toMatchObject({ passed: 1, upcoming: 1 });
    expect(preview!.next).toHaveLength(1);
    const outsider = { ...actor, scope: { departments: [], regions: [], jobAccess: "assigned" } } as unknown as WorkspaceSearchActor;
    expect(await previewTimeTrigger(outsider, trigger)).toMatchObject({ passed: 0, upcoming: 0, next: [] });
    const stranger = { ...actor, workspaceId: "another-workspace" } as WorkspaceSearchActor;
    expect(await previewTimeTrigger(stranger, trigger)).toMatchObject({ passed: 0, upcoming: 0 });
    expect(await previewTimeTrigger({ ...actor, permissions: [] } as unknown as WorkspaceSearchActor, trigger)).toBeNull();
    const [count] = await db.select({ total: sql<number>`count(*)::int` }).from(workflowRuns).where(eq(workflowRuns.workspaceId, fx.workspaceId));
    expect(count!.total).toBe(0);
  });
});
