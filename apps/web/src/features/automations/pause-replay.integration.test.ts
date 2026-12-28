import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  candidateTags,
  db,
  domainEventOutbox,
  member,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowRuns,
  workflowTriggerLog,
} from "@harly/db";

import { emitDomainEvent } from "@/server/events/emit";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

import { pauseWorkflow, resumeWorkflow, setWorkspaceAutomationEnabled } from "./data";
import { semanticGraphHash } from "./definition/hash";
import type { WorkflowGraphV2 } from "./definition/schema-v2";
import { dispatchDueWorkflowRuns, dispatchWorkflowEvent, dispatchWorkflowEventsFromOutbox } from "./dispatch";

vi.mock("server-only", () => ({}));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));

// The database is shared: this suite's scheduler must not start other suites' runs.
const mine = vi.hoisted(() => ({ workspaceId: "" }));
vi.mock("./runtime/due-runs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./runtime/due-runs")>();
  return {
    ...actual,
    findDueWorkflowRuns: async () =>
      (await actual.findDueWorkflowRuns(undefined, 1_000)).filter((run) => run.workspaceId === mine.workspaceId),
  };
});

// Lets a test resume between two of the dispatcher's reads.
const beforePauseCheck = vi.hoisted(() => ({ run: null as null | (() => Promise<unknown>) }));
vi.mock("./runtime/operational-policy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./runtime/operational-policy")>();
  return {
    ...actual,
    workspaceAutomationsEnabled: async (...args: Parameters<typeof actual.workspaceAutomationsEnabled>) => {
      const resume = beforePauseCheck.run;
      beforePauseCheck.run = null;
      await resume?.();
      return actual.workspaceAutomationsEnabled(...args);
    },
  };
});

const later = () => new Promise((resolve) => setTimeout(resolve, 30));

// Nothing that happened during a pause runs when it ends, as the screen says.
describe.skipIf(!runPipelineIntegration).each([1, 2])("resuming automations (database), engine v%i", { timeout: 30_000 }, (engineVersion) => {
  let fx: PipelineFixture;
  let versionId: string;

  beforeEach(async () => {
    fx = await createPipelineFixture();
    mine.workspaceId = fx.workspaceId;
    await db.insert(member).values({
      id: `member-${fx.userId}`,
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "owner",
      createdAt: new Date(),
    });
  });
  afterEach(async () => {
    await fx.cleanup();
  });

  async function publish() {
    const graph: WorkflowGraphV2 = {
      schemaVersion: 2,
      entryNodeId: "trigger",
      nodes: [
        { id: "trigger", type: "trigger", event: "application.stage_changed" },
        { id: "tag", type: "action", actionType: "add_tag", toolVersion: 1, failurePolicy: "stop", input: { label: { kind: "literal", value: "ran" } } },
        { id: "done", type: "end", result: "completed" },
      ],
      edges: [
        { id: "a", source: "trigger", port: "next", target: "tag" },
        { id: "b", source: "tag", port: "success", target: "done" },
      ],
    };
    const recipe = {
      trigger: { event: "application.stage_changed" as const },
      conditions: [],
      actions: [{ type: "add_tag" as const, config: { label: "ran" }, continueOnError: false }],
    };
    const publishedAt = new Date(Date.now() - 3_600_000);
    const [workflow] = await db
      .insert(workflowDefinitions)
      .values({
        workspaceId: fx.workspaceId,
        name: "Tag",
        triggerEvent: "application.stage_changed",
        createdById: fx.userId,
        engineVersion,
        status: "published",
        enabled: true,
        publishedAt,
        ...recipe,
      })
      .returning();
    const [version] = await db
      .insert(workflowDefinitionVersions)
      .values({
        workspaceId: fx.workspaceId,
        workflowId: workflow!.id,
        name: "Tag",
        version: 1,
        publishedAt,
        createdById: fx.userId,
        triggerEvent: "application.stage_changed",
        ...(engineVersion === 2 ? { schemaVersion: 2, graph, contentHash: semanticGraphHash(graph) } : {}),
        ...recipe,
      })
      .returning();
    if (engineVersion === 2) {
      await db.update(workflowDefinitions).set({ publishedVersionId: version!.id }).where(eq(workflowDefinitions.id, workflow!.id));
    }
    versionId = version!.id;
    return workflow!.id;
  }

  /** A candidate is moved. `fast` is the request's own delivery, which the scheduler repeats. */
  async function move({ fast }: { fast: boolean }) {
    const target = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const payload = { application: { id: target.applicationId, candidateId: target.candidateId, jobId: fx.jobId } };
    await emitDomainEvent({
      name: "application.stage_changed",
      workspaceId: fx.workspaceId,
      aggregateType: "application",
      aggregateId: target.applicationId,
      payload,
    });
    const [event] = await db.select().from(domainEventOutbox).where(eq(domainEventOutbox.aggregateId, target.applicationId));
    if (fast) await dispatchWorkflowEvent(fx.workspaceId, "application.stage_changed", payload, { sourceEventId: event!.eventId });
    return target.candidateId;
  }

  /** Everything the scheduler would do from now on. */
  async function settle() {
    await dispatchWorkflowEventsFromOutbox(500);
    await db.update(workflowRuns).set({ nextAttemptAt: new Date(0) }).where(and(eq(workflowRuns.workspaceId, fx.workspaceId), eq(workflowRuns.status, "running")));
    await dispatchDueWorkflowRuns();
    await vi.waitFor(async () => {
      const open = await db
        .select({ id: workflowRuns.id })
        .from(workflowRuns)
        .where(and(eq(workflowRuns.workspaceId, fx.workspaceId), eq(workflowRuns.status, "running")));
      expect(open).toEqual([]);
    }, 20_000);
  }
  const tagged = async () =>
    (await db.select({ id: candidateTags.candidateId }).from(candidateTags).where(eq(candidateTags.workspaceId, fx.workspaceId))).map((row) => row.id).sort();
  /** Said when an expectation fails: who ran, when, and what was noted. */
  const state = async () =>
    JSON.stringify({
      definitions: await db
        .select({ at: workflowDefinitions.timeActivatedAt, published: workflowDefinitions.publishedAt, enabled: workflowDefinitions.enabled })
        .from(workflowDefinitions)
        .where(eq(workflowDefinitions.workspaceId, fx.workspaceId)),
      events: await db
        .select({ id: domainEventOutbox.eventId, at: domainEventOutbox.createdAt, dispatched: domainEventOutbox.automationsDispatchedAt, error: domainEventOutbox.automationLastError })
        .from(domainEventOutbox)
        .where(eq(domainEventOutbox.workspaceId, fx.workspaceId)),
      runs: await db
        .select({ event: workflowRuns.sourceEventId, status: workflowRuns.status, error: workflowRuns.error, at: workflowRuns.startedAt, finished: workflowRuns.finishedAt, by: workflowRuns.lockedBy, candidate: workflowRuns.candidateId })
        .from(workflowRuns)
        .where(eq(workflowRuns.workspaceId, fx.workspaceId)),
      skips: await db.select().from(workflowTriggerLog).where(eq(workflowTriggerLog.workspaceId, fx.workspaceId)),
    });
  const everything = (enabled: boolean) =>
    setWorkspaceAutomationEnabled({ workspaceId: fx.workspaceId, actorId: fx.userId, enabled, reason: "test" });

  it.each([true, false])("skips what happened while the workspace was paused (delivered at once: %s)", async (fast) => {
    await publish();
    await later();
    await everything(false);
    await move({ fast });
    await later();
    await everything(true);
    await later();
    const after = await move({ fast: false });
    await settle();
    expect(await tagged(), await state()).toEqual([after]);
  });

  it.each([true, false])("skips what happened while the workflow was paused (delivered at once: %s)", async (fast) => {
    const id = await publish();
    await later();
    await pauseWorkflow({ workspaceId: fx.workspaceId, id });
    await move({ fast });
    await later();
    await resumeWorkflow({ workspaceId: fx.workspaceId, id });
    await later();
    const after = await move({ fast: false });
    await settle();
    expect(await tagged(), await state()).toEqual([after]);
  });

  // Another scheduler delivers the event of a pause just as somebody resumes.
  it("does not run an event of the pause when resuming lands in the middle of its delivery", async () => {
    await publish();
    await later();
    await everything(false);
    await later();
    await move({ fast: false });
    await later();
    beforePauseCheck.run = () => everything(true);
    await dispatchWorkflowEventsFromOutbox(500);
    await settle();
    expect(await tagged(), await state()).toEqual([]);
  });

  it("closes what 0.6.4 kept for the end of the pause", async () => {
    const id = await publish();
    await everything(false);
    await later();
    await db.insert(workflowRuns).values({
      workspaceId: fx.workspaceId,
      workflowId: id,
      triggerEvent: "application.stage_changed",
      triggerPayload: {},
      status: "running",
      engineVersion,
      ...(engineVersion === 2 ? { logicalStatus: "queued", versionId, cursorNodeId: "trigger", contextSnapshot: {} } : {}),
    });
    await later();
    await everything(true);
    const [run] = await db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, id));
    expect(run).toMatchObject({ status: "cancelled", error: "WORKSPACE_PAUSED" });
  });

  it("finishes what had started before the pause", async () => {
    const id = await publish();
    await later();
    // Created, and waiting for its turn when somebody pauses.
    await db.update(workflowDefinitions).set({ circuitOpenUntil: new Date(Date.now() + 1_000) }).where(eq(workflowDefinitions.id, id));
    const before = await move({ fast: true });
    await later();
    await everything(false);
    await later();
    await everything(true);
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    await settle();
    expect(await tagged(), await state()).toEqual([before]);
  });
});
