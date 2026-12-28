import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import {
  activityEvents,
  candidateTags,
  candidates,
  db,
  emailOutbox,
  member,
  user,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowNodeExecutions,
  workflowRuns,
} from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));

import { transitionApplications, type ApplicationTransition } from "@/features/applications/transitions";
import { cancelDelivery } from "@/features/email-outbox/service";

import { semanticGraphHash } from "./definition/hash";
import type { WorkflowGraphV2 } from "./definition/schema-v2";
import { reclaimStalledWorkflowRuns } from "./dispatch";
import { runWorkflow } from "./engine";
import { runWorkflowV2 } from "./runtime/worker";
import type { Action, WorkflowEvent } from "./schema";

const WAITING = "WAITING_FOR_REJECTION_NOTICE";
const email = (extra: Record<string, unknown> = {}): Action => ({
  type: "send_email",
  config: { subject: "Hello", body: "A note", ...extra },
  continueOnError: false,
});
const TAG: Action = { type: "add_tag", config: { label: "seen" }, continueOnError: false };

function graphOf(event: WorkflowEvent, actions: Action[]): WorkflowGraphV2 {
  const ids = actions.map((_, index) => `action_${index}`);
  return {
    schemaVersion: 2,
    entryNodeId: "trigger",
    nodes: [
      { id: "trigger", type: "trigger", event },
      ...actions.map((action, index) => ({
        id: ids[index]!,
        type: "action" as const,
        actionType: action.type,
        toolVersion: 1,
        failurePolicy: "stop" as const,
        input: Object.fromEntries(
          Object.entries(action.config).map(([key, value]) => [key, { kind: "literal" as const, value: value as string }]),
        ),
      })),
      { id: "done", type: "end", result: "completed" },
    ],
    edges: [
      { id: "e_t", source: "trigger", port: "next", target: ids[0]! },
      ...ids.map((id, index) => ({ id: `e_${id}`, source: id, port: "success", target: ids[index + 1] ?? "done" })),
    ],
  };
}

describe.skipIf(!runPipelineIntegration)("automations and a delayed rejection (database)", () => {
  let fx: PipelineFixture;
  let teammate: string;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    teammate = `teammate-${fx.workspaceId}@example.test`;
    const colleague = `colleague-${fx.workspaceId}`;
    await db.insert(user).values({ id: colleague, name: "Colleague", email: teammate, createdAt: new Date(), updatedAt: new Date() });
    await db.insert(member).values(
      [fx.userId, colleague].map((userId) => ({
        id: `member-${userId}`,
        organizationId: fx.workspaceId,
        userId,
        role: "owner",
        createdAt: new Date(),
      })),
    );
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  // A scheduler of another suite on this database delivers this workspace's events
  // too. A workflow left on would answer the rejections of the tests after it.
  afterEach(async () => {
    await db.update(workflowDefinitions).set({ enabled: false }).where(eq(workflowDefinitions.workspaceId, fx.workspaceId));
  });

  type Target = { applicationId: string; candidateId: string };

  const transition = (applicationId: string, change: ApplicationTransition) =>
    transitionApplications({
      workspaceId: fx.workspaceId,
      actor: allowAllActor(fx.userId),
      applicationIds: [applicationId],
      transition: change,
    });

  async function rejected(emailDelayHours: 0 | 24 = 24): Promise<Target> {
    const target = await fx.addApplication({ stageId: fx.stages.screening!.id });
    await transition(target.applicationId, {
      kind: "reject",
      rejection: { reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours },
    });
    return target;
  }

  const rejectionEmail = async (target: Target) =>
    (
      await db
        .select()
        .from(emailOutbox)
        .where(and(eq(emailOutbox.kind, "pipeline.rejected"), sql`${emailOutbox.payload}->>'applicationId' = ${target.applicationId}`))
    )[0]!;

  async function dueAt(target: Target, due: Date) {
    await db
      .update(emailOutbox)
      .set({ updatedAt: new Date(due.getTime() - 60_000) })
      .where(eq(emailOutbox.id, (await rejectionEmail(target)).id));
    await db
      .update(activityEvents)
      .set({ metadata: sql`${activityEvents.metadata} || jsonb_build_object('candidateNoticeAt', ${due.toISOString()}::text)` })
      .where(and(eq(activityEvents.entityId, target.applicationId), eq(activityEvents.type, "application.rejected")));
  }

  /** Move the due time ten minutes into the past. */
  async function letTheDelayPass(target: Target, runId: string) {
    await dueAt(target, new Date(Date.now() - 10 * 60_000));
    await wake(runId);
  }

  const wake = (runId: string) =>
    db.update(workflowRuns).set({ nextAttemptAt: new Date(Date.now() - 1_000) }).where(eq(workflowRuns.id, runId));

  for (const engine of [1, 2] as const) {
    describe(`engine v${engine}`, () => {
      async function start(
        target: Target,
        actions: Action[],
        options: { event?: WorkflowEvent; candidateOnly?: boolean; parentRunId?: string } = {},
      ) {
        const event = options.event ?? "application.rejected";
        const recipe = { trigger: { event }, conditions: [], actions };
        const graph = engine === 2 ? graphOf(event, actions) : null;
        const [workflow] = await db
          .insert(workflowDefinitions)
          .values({
            workspaceId: fx.workspaceId,
            name: "Rejection follow-up",
            triggerEvent: event,
            createdById: fx.userId,
            engineVersion: engine,
            ...recipe,
          })
          .returning();
        const [version] = graph
          ? await db
              .insert(workflowDefinitionVersions)
              .values({
                workspaceId: fx.workspaceId,
                workflowId: workflow!.id,
                name: "Rejection follow-up",
                version: 1,
                schemaVersion: 2,
                graph,
                contentHash: semanticGraphHash(graph),
                publishedAt: new Date(),
                createdById: fx.userId,
                triggerEvent: event,
                ...recipe,
              })
              .returning()
          : [];
        const payload = options.candidateOnly
          ? { candidate: { id: target.candidateId } }
          : { application: { id: target.applicationId, candidateId: target.candidateId, jobId: fx.jobId } };
        const [run] = await db
          .insert(workflowRuns)
          .values({
            workspaceId: fx.workspaceId,
            workflowId: workflow!.id,
            triggerEvent: event,
            triggerPayload: payload,
            parentRunId: options.parentRunId,
            nextAttemptAt: new Date(Date.now() - 60_000),
            ...(graph
              ? {
                  engineVersion: 2,
                  versionId: version!.id,
                  logicalStatus: "queued",
                  cursorNodeId: graph.entryNodeId,
                  contextSnapshot: payload,
                }
              : { definitionSnapshot: { ...recipe, createdById: fx.userId } }),
          })
          .returning();
        return run!.id;
      }

      const go = (runId: string) => (engine === 2 ? runWorkflowV2(runId) : runWorkflow(runId));
      const runOf = async (runId: string) =>
        (await db.select().from(workflowRuns).where(eq(workflowRuns.id, runId)))[0]!;
      const emailsTo = async (address: string) =>
        db
          .select()
          .from(emailOutbox)
          .where(and(eq(emailOutbox.kind, "automation.email"), sql`${emailOutbox.payload}->>'to' = ${address}`));
      const addressOf = async (target: Target) =>
        (await db.select().from(candidates).where(eq(candidates.id, target.candidateId)))[0]!.email;
      const emailed = async (target: Target) => (await emailsTo(await addressOf(target))).length;
      const tagsOf = (target: Target) =>
        db.select().from(candidateTags).where(eq(candidateTags.candidateId, target.candidateId));

      it("emails the candidate only once the rejection is due", async () => {
        const target = await rejected();
        const runId = await start(target, [TAG, email()]);
        await go(runId);
        // The team's own record is kept at once.
        expect(await tagsOf(target)).toHaveLength(1);
        expect(await emailed(target)).toBe(0);
        const waiting = await runOf(runId);
        expect(waiting).toMatchObject({ status: "running", error: WAITING, lockedBy: null });
        expect(waiting.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 23 * 60 * 60_000);
        if (engine === 1) expect(waiting.attemptCount).toBe(0);

        // Asked again too early: still nothing, and still no attempt spent.
        await wake(runId);
        await go(runId);
        expect(await emailed(target)).toBe(0);
        const executions = await db.select().from(workflowNodeExecutions).where(eq(workflowNodeExecutions.runId, runId));
        expect(executions.map((row) => row.nodeId)).toEqual(engine === 2 ? ["action_0"] : []);

        await letTheDelayPass(target, runId);
        await reclaimStalledWorkflowRuns();
        await go(runId);
        expect(await emailed(target)).toBe(1);
        expect(await runOf(runId)).toMatchObject({ status: "succeeded", error: null });
      });

      it("goes on within about a minute of the rejection email leaving", async () => {
        const target = await rejected();
        const runId = await start(target, [email()]);
        // Due a moment ago, and the email is still in the queue.
        await dueAt(target, new Date(Date.now() - 5_000));
        await go(runId);
        const waiting = await runOf(runId);
        expect(waiting).toMatchObject({ status: "running", error: WAITING });
        expect(waiting.nextAttemptAt.getTime()).toBeLessThan(Date.now() + 90_000);
        expect(await emailed(target)).toBe(0);

        await db
          .update(emailOutbox)
          .set({ status: "sent", sentAt: new Date() })
          .where(eq(emailOutbox.id, (await rejectionEmail(target)).id));
        await wake(runId);
        await go(runId);
        expect(await emailed(target)).toBe(1);
        expect(await runOf(runId)).toMatchObject({ status: "succeeded", error: null });
      });

      it("is not taken for a stalled run while it waits", async () => {
        const target = await rejected();
        const runId = await start(target, [email()]);
        await go(runId);
        await db
          .update(workflowRuns)
          .set({ startedAt: new Date(Date.now() - 60 * 60_000), nextAttemptAt: new Date(Date.now() - 1_000) })
          .where(eq(workflowRuns.id, runId));
        await reclaimStalledWorkflowRuns();
        expect(await runOf(runId)).toMatchObject({ error: WAITING });
        expect((await runOf(runId)).nextAttemptAt.getTime()).toBeLessThan(Date.now());
      });

      it("holds a step that names only the candidate", async () => {
        const target = await rejected();
        const runId = await start(target, [email()], { event: "candidate.created", candidateOnly: true });
        await go(runId);
        expect(await emailed(target)).toBe(0);
        expect(await runOf(runId)).toMatchObject({ error: WAITING });
      });

      it("writes to a teammate at once", async () => {
        const target = await rejected();
        const runId = await start(target, [email({ toEmail: teammate })]);
        await go(runId);
        // These workflows stay live, and other suites run the cron over the whole
        // database: count only what this run sent.
        const mine = (await emailsTo(teammate)).filter((row) => row.dedupeKey?.includes(runId));
        expect(mine).toHaveLength(1);
      });

      it("behaves as before when the rejection is not delayed", async () => {
        const target = await rejected(0);
        await go(await start(target, [email()]));
        expect(await emailed(target)).toBe(1);
      });

      it("never runs when the rejection email is cancelled, even after its time", async () => {
        const target = await rejected();
        const runId = await start(target, [email(), TAG]);
        await go(runId);
        expect(await cancelDelivery({ workspaceId: fx.workspaceId, id: (await rejectionEmail(target)).id })).toEqual({ ok: true });
        await letTheDelayPass(target, runId);
        await go(runId);
        expect(await emailed(target)).toBe(0);
        expect(await tagsOf(target)).toHaveLength(0);
        expect(await runOf(runId)).toMatchObject({ status: "skipped", error: "REJECTION_EMAIL_CANCELLED" });
        const [workflow] = await db
          .select()
          .from(workflowDefinitions)
          .where(eq(workflowDefinitions.id, (await runOf(runId)).workflowId));
        expect(workflow!.consecutiveFailureCount).toBe(0);
      });

      it("drops what the rejection started when it is undone, and keeps the rest", async () => {
        const target = await rejected();
        const fromRejection = await start(target, [email()]);
        const unrelated = await start(target, [email()], { event: "application.created" });
        await go(fromRejection);
        await go(unrelated);
        const parent = await start(target, [TAG]);
        await go(parent);
        const child = await start(target, [email()], { event: "candidate.created", candidateOnly: true, parentRunId: parent });
        await go(child);
        expect(await emailed(target)).toBe(0);

        await transition(target.applicationId, { kind: "reactivate", sendEmail: false });
        for (const runId of [fromRejection, child]) {
          await wake(runId);
          await go(runId);
          expect(await runOf(runId)).toMatchObject({ status: "skipped", error: "REJECTION_WITHDRAWN" });
        }
        expect(await emailed(target)).toBe(0);

        await wake(unrelated);
        await go(unrelated);
        expect(await emailed(target)).toBe(1);
      });
    });
  }
});
