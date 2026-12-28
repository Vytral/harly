import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";

import {
  candidateTags,
  db,
  domainEventOutbox,
  member,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowRunBuckets,
  workflowRuns,
  workspaceAutomationPolicies,
} from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

vi.hoisted(() => {
  process.env.HARLY_DB_POOL_MAX = "10";
});

// Inside a request, Next runs `after` callbacks once the response is sent, so
// every run a cron request queues starts at the same moment.
const request = vi.hoisted(() => ({ open: false, deferred: [] as (() => void)[] }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => void) => {
    if (!request.open) throw new Error("outside a request");
    request.deferred.push(task);
  },
}));
vi.mock("@/features/pipeline/emails", () => ({
  sendPipelineEmails: vi.fn(async () => ({ queued: 0, sent: 0, failed: 0 })),
}));

import { transitionApplications } from "@/features/applications/transitions";
import { emitDomainEvent } from "@/server/events/emit";
import { emitWebhookEvent } from "@/server/webhooks/emit";

import { semanticGraphHash } from "./definition/hash";
import type { WorkflowGraphV2 } from "./definition/schema-v2";
import { dispatchWorkflowEvent, dispatchWorkflowEventsFromOutbox } from "./dispatch";

const EVENTS = 100;
/** Far above what the burst takes (a few seconds); a wedged pool never ends. */
const BOUND_MS = 60_000;
/** Lifted limits, so every event starts a run at once. */
const LIMITS = { maxRunsPerMinute: 10_000, maxExternalActionsPerMinute: 10_000 };

/** How the events arrive: the web request, the scheduler's outbox cron, or runs resumed by an event wait. */
type Entry = "web" | "outbox" | "wait";

async function until(condition: () => Promise<boolean>, expired: () => boolean) {
  while (!(await condition())) {
    if (expired()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe.skipIf(!runPipelineIntegration)("a burst of automation runs and the connection pool", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    await db.insert(member).values({
      id: `member-${fx.userId}`,
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "owner",
      createdAt: new Date(),
    });
    await db
      .insert(workspaceAutomationPolicies)
      .values({ workspaceId: fx.workspaceId, ...LIMITS, maxConcurrentRuns: 10_000 });
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  async function publish(engine: 1 | 2, entry: Entry, maxRunsPerMinute = LIMITS.maxRunsPerMinute) {
    const event = "application.stage_changed";
    const recipe = {
      trigger: { event },
      conditions: [],
      actions: [{ type: "add_tag", config: { label: `v${engine}-${entry}` }, continueOnError: false }],
    };
    const graph: WorkflowGraphV2 = {
      schemaVersion: 2,
      entryNodeId: "trigger",
      nodes: [
        { id: "trigger", type: "trigger", event },
        {
          id: "tag",
          type: "action",
          actionType: "add_tag",
          toolVersion: 1,
          failurePolicy: "stop",
          input: { label: { kind: "literal", value: `v${engine}-${entry}` } },
        },
        ...(entry === "wait"
          ? [{ id: "hold", type: "wait" as const, kind: "event" as const, eventName: "application.rejected", resourceId: { kind: "trigger" as const, path: "application.id" } }]
          : []),
        { id: "done", type: "end", result: "completed" },
      ],
      edges: [
        ...(entry === "wait"
          ? [
              { id: "h", source: "trigger", port: "next", target: "hold" },
              { id: "a", source: "hold", port: "matched", target: "tag" },
              { id: "t", source: "hold", port: "expired", target: "done" },
            ]
          : [{ id: "a", source: "trigger", port: "next", target: "tag" }]),
        { id: "b", source: "tag", port: "success", target: "done" },
      ],
    };
    const [workflow] = await db
      .insert(workflowDefinitions)
      .values({
        workspaceId: fx.workspaceId,
        name: `Burst v${engine} ${entry} ${maxRunsPerMinute}`,
        triggerEvent: event,
        createdById: fx.userId,
        engineVersion: engine,
        status: "published",
        enabled: true,
        ...LIMITS,
        maxRunsPerMinute,
        ...recipe,
      })
      .returning();
    if (engine === 2) {
      const [version] = await db
        .insert(workflowDefinitionVersions)
        .values({
          workspaceId: fx.workspaceId,
          workflowId: workflow!.id,
          name: "Burst",
          version: 1,
          schemaVersion: 2,
          graph,
          contentHash: semanticGraphHash(graph),
          publishedAt: new Date(),
          createdById: fx.userId,
          triggerEvent: event,
          ...recipe,
        })
        .returning();
      await db
        .update(workflowDefinitions)
        .set({ publishedVersionId: version!.id })
        .where(eq(workflowDefinitions.id, workflow!.id));
    }
    return workflow!.id;
  }

  /** What the outbox cron does with each stored event, limited to the ones of this case. */
  async function consume(applicationIds: string[]) {
    const rows = await db
      .select()
      .from(domainEventOutbox)
      .where(
        and(
          eq(domainEventOutbox.workspaceId, fx.workspaceId),
          eq(domainEventOutbox.eventName, "application.stage_changed"),
          inArray(domainEventOutbox.aggregateId, applicationIds),
        ),
      )
      .orderBy(asc(domainEventOutbox.id));
    expect(rows).toHaveLength(applicationIds.length);
    for (const row of rows) {
      await dispatchWorkflowEvent(fx.workspaceId, "application.stage_changed", row.payload as Record<string, unknown>, {
        sourceEventId: row.eventId,
        sourceEventSequence: row.id,
      });
    }
  }

  async function burst(
    workflowId: string,
    entry: Entry,
    targets: { applicationId: string; candidateId: string }[],
    settled: () => Promise<boolean>,
    expired: () => boolean,
  ) {
    const eventOf = (target: (typeof targets)[number]) => ({
      application: { id: target.applicationId, candidateId: target.candidateId, jobId: fx.jobId },
      toStageId: fx.stages.screening!.id,
    });
    const inState = async (column: "status" | "logicalStatus", value: "succeeded" | "waiting") => {
      const rows = await db
        .select({ id: workflowRuns.id })
        .from(workflowRuns)
        .where(and(eq(workflowRuns.workflowId, workflowId), eq(workflowRuns[column], value)));
      return rows.length === EVENTS;
    };

    if (entry === "outbox") {
      // Committed but never dispatched, as after a crash: the cron is the only consumer.
      for (const target of targets) {
        await emitDomainEvent({
          name: "application.stage_changed",
          workspaceId: fx.workspaceId,
          aggregateType: "application",
          aggregateId: target.applicationId,
          payload: eventOf(target),
        });
      }
      request.open = true;
      await consume(targets.map((target) => target.applicationId));
      request.open = false;
      for (const task of request.deferred.splice(0)) task();
    } else {
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor: allowAllActor(fx.userId),
        applicationIds: targets.map((target) => target.applicationId),
        transition: { kind: "move", toStageId: fx.stages.screening!.id },
      });
    }
    if (entry === "wait") {
      await until(() => inState("logicalStatus", "waiting"), expired);
      await Promise.all(
        targets.map((target) =>
          emitWebhookEvent(fx.workspaceId, "application.rejected", { application: eventOf(target).application }),
        ),
      );
    }
    await until(settled, expired);
  }

  const countRuns = async (workflowId: string) => {
    const runs = await db
      .select({ status: workflowRuns.status })
      .from(workflowRuns)
      .where(eq(workflowRuns.workflowId, workflowId));
    return { all: runs.length, succeeded: runs.filter((run) => run.status === "succeeded").length };
  };

  const admittedByMinute = async (workflowId: string) =>
    (
      await db
        .select({ reserved: workflowRunBuckets.reserved })
        .from(workflowRunBuckets)
        .where(eq(workflowRunBuckets.workflowId, workflowId))
    ).map((bucket) => bucket.reserved);

  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

  async function runBurst(workflowId: string, entry: Entry, settled: () => Promise<boolean>) {
    const targets = [];
    for (let i = 0; i < EVENTS; i += 1) targets.push(await fx.addApplication({ stageId: fx.stages.applied!.id }));
    let expired = false;
    let timer: NodeJS.Timeout | undefined;
    const outcome = await Promise.race([
      burst(workflowId, entry, targets, settled, () => expired).then(() => "finished"),
      new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve("timed out"), BOUND_MS);
      }),
    ]);
    expired = true;
    clearTimeout(timer);
    if (outcome !== "finished") {
      // Close the wedged pool so the suite ends instead of hanging with it;
      // queued work fails against it before the next case opens a new one.
      await db.$client.end({ timeout: 0 });
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      globalThis.harlyDatabase = undefined;
    }
    expect(outcome).toBe("finished");
    return targets.map((target) => target.applicationId);
  }

  const disable = (workflowId: string) =>
    db.update(workflowDefinitions).set({ enabled: false }).where(eq(workflowDefinitions.id, workflowId));

  it.each([
    { engine: 2, entry: "web" },
    { engine: 1, entry: "web" },
    { engine: 2, entry: "outbox" },
    { engine: 2, entry: "wait" },
  ] as const)(
    "engine v$engine via $entry: 100 runs finish on a pool of 10, once each",
    async ({ engine, entry }) => {
      const workflowId = await publish(engine, entry);
      // The scheduler overlaps with the burst, and still holds the events of the
      // cases before: they happened before this workflow was published.
      let done = entry === "web";
      const scheduler = (async () => {
        while (!done) {
          await dispatchWorkflowEventsFromOutbox(500);
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      })();
      const applicationIds = await runBurst(workflowId, entry, async () => (await countRuns(workflowId)).succeeded >= EVENTS);
      done = true;
      await scheduler;

      // The same events delivered again, twice at once, add nothing.
      await Promise.all([consume(applicationIds), consume(applicationIds)]);
      expect(await countRuns(workflowId)).toEqual({ all: EVENTS, succeeded: EVENTS });
      const tags = await db
        .select({ id: candidateTags.id })
        .from(candidateTags)
        .where(and(eq(candidateTags.workspaceId, fx.workspaceId), eq(candidateTags.label, `v${engine}-${entry}`)));
      expect(tags).toHaveLength(EVENTS);
      await disable(workflowId);
    },
    BOUND_MS + 60_000,
  );

  it(
    "keeps the per-minute admission limit exact and leaves the rest queued",
    async () => {
      const workflowId = await publish(2, "web", 30);
      await runBurst(workflowId, "web", async () => {
        const runs = await countRuns(workflowId);
        return runs.all === EVENTS && runs.succeeded === sum(await admittedByMinute(workflowId));
      });

      const admitted = await admittedByMinute(workflowId);
      expect(Math.max(...admitted)).toBe(30);
      const deferred = await db
        .select({ nextAttemptAt: workflowRuns.nextAttemptAt })
        .from(workflowRuns)
        .where(and(eq(workflowRuns.workflowId, workflowId), eq(workflowRuns.logicalStatus, "queued")));
      expect(deferred).toHaveLength(EVENTS - sum(admitted));
      await disable(workflowId);
    },
    BOUND_MS + 60_000,
  );
});
