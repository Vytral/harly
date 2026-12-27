import { randomUUID } from "node:crypto";

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray, sql } from "drizzle-orm";

import {
  activityEvents,
  applications,
  auditLogs,
  candidateNotes,
  candidates,
  db,
  emailOutbox,
  member,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowNodeAttempts,
  workflowNodeExecutions,
  workflowRuns,
} from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

const session = vi.hoisted(() => ({ actor: null as unknown }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => {},
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: async () => {
    const actor = session.actor as { workspaceId: string; userId: string };
    return { organization: { id: actor.workspaceId }, user: { id: actor.userId } };
  },
}));
vi.mock("@/features/search/workspace-search", () => ({ resolveSearchActor: async () => session.actor }));

import { anonymizeCandidateForRetention } from "@/features/candidates/retention";
import type { WorkspaceSearchActor } from "@/features/search/scope";

import { getRunAction, listRunsAction } from "../actions";
import { listPendingWorkflowApprovals, replayRunFromStep } from "../data";
import { semanticGraphHash } from "../definition/hash";
import type { WorkflowGraphV2, WorkflowNode } from "../definition/schema-v2";
import { createTriggeredRun } from "../create-run";
import { createRegistryActionAdapter, resolveWorkflowApproval, runWorkflowV2, type ActionAdapter } from "../runtime/worker";
import { bulkRetryAction } from "./actions";
import { acknowledgeRuns, countAttention, getRunDetail, listAttention, listRuns, listWorkflowStats } from "./data";
import { bulkRetry, retryRun, retryRunWithCurrentVersion } from "./retry";

const literal = (value: string) => ({ kind: "literal" as const, value });
type Step = Extract<WorkflowNode, { type: "action" }>;
const action = (id: string, actionType: Step["actionType"], input: Record<string, string>): Step => ({
  id,
  type: "action",
  actionType,
  toolVersion: 1,
  failurePolicy: "stop",
  input: Object.fromEntries(Object.entries(input).map(([key, value]) => [key, literal(value)])),
});

/** trigger, then each step on success, then end. */
function chain(...steps: WorkflowNode[]): WorkflowGraphV2 {
  const nodes: WorkflowNode[] = [
    { id: "trigger", type: "trigger", event: "application.created", filter: {} },
    ...steps,
    { id: "done", type: "end", result: "completed" },
  ];
  const edges = nodes.slice(0, -1).flatMap((node, index) => {
    const target = nodes[index + 1]!.id;
    const ports = node.type === "trigger" ? ["next"] : node.type === "approval" ? ["approved", "rejected", "expired"] : ["success"];
    return ports.map((port) => ({
      id: `${node.id}-${port}`,
      source: node.id,
      port,
      target: port === "rejected" || port === "expired" ? "done" : target,
    }));
  });
  return { schemaVersion: 2, entryNodeId: "trigger", nodes, edges };
}

const note = action("note", "add_note", { body: "Seen by the automation" });
const email = action("email", "send_email", { subject: "Thanks", body: "<p>We got it.</p>" });
const badMove = action("move", "move_stage", { toStageName: "No such stage" });
const goodMove = action("move", "move_stage", { toStageKind: "interview" });

describe.skipIf(!runPipelineIntegration)("automation activity (database)", () => {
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
    await db.delete(workflowRuns).where(inArray(workflowRuns.workspaceId, ids));
  });
  afterAll(async () => {
    for (const fx of fixtures) await fx.cleanup();
  });

  const actorFor = (fx: PipelineFixture, over: Partial<WorkspaceSearchActor> = {}): WorkspaceSearchActor => ({
    workspaceId: fx.workspaceId,
    userId: fx.userId,
    permissions: ["automations:manage", "candidates:view"],
    scope: { jobAccess: "all", departments: [], regions: [] },
    ...over,
  });
  /** Manages automations but is on no hiring team. */
  const outsider = (fx: PipelineFixture) =>
    actorFor(fx, { scope: { jobAccess: "assigned", departments: [], regions: [] } });

  async function publish(fx: PipelineFixture, graph: WorkflowGraphV2, workflowId?: string) {
    const recipe = { trigger: { event: "application.created", filter: {} }, conditions: [], actions: [] };
    const id =
      workflowId ??
      (
        await db
          .insert(workflowDefinitions)
          .values({
            workspaceId: fx.workspaceId,
            name: "Welcome",
            triggerEvent: "application.created",
            createdById: fx.userId,
            engineVersion: 2,
            maxRunsPerMinute: 10_000,
            maxExternalActionsPerMinute: 10_000,
            publishedAt: new Date(),
            ...recipe,
          })
          .returning()
      )[0]!.id;
    const previous = await db
      .select({ id: workflowDefinitionVersions.id })
      .from(workflowDefinitionVersions)
      .where(eq(workflowDefinitionVersions.workflowId, id));
    const [version] = await db
      .insert(workflowDefinitionVersions)
      .values({
        workspaceId: fx.workspaceId,
        workflowId: id,
        name: "Welcome",
        version: previous.length + 1,
        schemaVersion: 2,
        graph,
        contentHash: semanticGraphHash(graph),
        publishedAt: new Date(),
        createdById: fx.userId,
        triggerEvent: "application.created",
        ...recipe,
      })
      .returning();
    await db.update(workflowDefinitions).set({ publishedVersionId: version!.id }).where(eq(workflowDefinitions.id, id));
    return { workflowId: id, versionId: version!.id };
  }

  async function person(fx: PipelineFixture, firstName = "Zelda") {
    const target = await fx.addApplication({ stageId: fx.stages.applied!.id });
    await db.update(candidates).set({ firstName, lastName: "Quimby" }).where(eq(candidates.id, target.candidateId));
    return target;
  }

  async function start(
    fx: PipelineFixture,
    published: { workflowId: string; versionId: string },
    target: { applicationId: string; candidateId: string },
  ) {
    const [workflow] = await db.select().from(workflowDefinitions).where(eq(workflowDefinitions.id, published.workflowId));
    const payload = {
      application: { id: target.applicationId, candidateId: target.candidateId },
      candidate: { id: target.candidateId, firstName: "Zelda", lastName: "Quimby" },
    };
    const created = await createTriggeredRun(db, {
      workspaceId: fx.workspaceId,
      workflow: workflow! as never,
      version: { id: published.versionId, entryNodeId: "trigger" },
      triggerEvent: "application.created",
      payload,
      context: payload,
      sourceEventId: null,
      applicationId: target.applicationId,
      candidateId: target.candidateId,
      admit: false,
    });
    if (created.kind !== "created") throw new Error(created.kind);
    return created.runId;
  }

  /** The real actions, except where a node is told to end otherwise. */
  function adapter(ends: Record<string, "failed" | "uncertain" | "retryable"> = {}) {
    const real = createRegistryActionAdapter();
    const calls: string[] = [];
    const wrapped: ActionAdapter = {
      async execute(request) {
        calls.push(request.node.id);
        const end = ends[request.node.id];
        if (end === "uncertain") return { status: "uncertain", code: "PROVIDER_TIMEOUT" };
        if (end) return { status: "failed", code: "PROVIDER_FAILURE", retryable: end === "retryable" };
        return real.execute(request);
      },
    };
    return { calls, wrapped };
  }

  const run = async (runId: string, ends?: Parameters<typeof adapter>[0]) => {
    const used = adapter(ends);
    const outcome = await runWorkflowV2(runId, { actionAdapter: used.wrapped });
    return { ...outcome, calls: used.calls };
  };
  const rowOf = async (runId: string) => (await db.select().from(workflowRuns).where(eq(workflowRuns.id, runId)))[0]!;
  const retriesOf = (runId: string) => db.select().from(workflowRuns).where(eq(workflowRuns.replayOfRunId, runId));
  const emails = async (fx: PipelineFixture) =>
    db
      .select()
      .from(emailOutbox)
      .where(and(eq(emailOutbox.workspaceId, fx.workspaceId), eq(emailOutbox.kind, "automation.email")));
  const notes = (candidateId: string) => db.select().from(candidateNotes).where(eq(candidateNotes.candidateId, candidateId));

  async function failedRun(fx: PipelineFixture, graph = chain(note, email, badMove)) {
    const published = await publish(fx, graph);
    const target = await person(fx);
    const runId = await start(fx, published, target);
    await run(runId);
    expect((await rowOf(runId)).logicalStatus).toBe("failed");
    return { published, target, runId };
  }

  it("retries with the current version without sending, noting or moving twice", async () => {
    const fx = await workspace();
    const { published, target, runId } = await failedRun(fx);
    expect(await emails(fx)).toHaveLength(1);
    expect(await notes(target.candidateId)).toHaveLength(1);

    await publish(fx, chain(note, email, goodMove), published.workflowId);
    const retry = await retryRunWithCurrentVersion(actorFor(fx), { runId });
    const outcome = await run(retry.id);

    expect(outcome.status).toBe("succeeded");
    expect(outcome.calls).toEqual(["move"]);
    expect(await emails(fx)).toHaveLength(1);
    expect(await notes(target.candidateId)).toHaveLength(1);
    const [application] = await db.select().from(applications).where(eq(applications.id, target.applicationId));
    expect(application!.currentStageId).toBe(fx.stages.interview!.id);
    const source = await rowOf(runId);
    expect(source.acknowledgedById).toBe(fx.userId);
    expect(retry).toMatchObject({ replayOfRunId: runId, rootRunId: runId, candidateId: target.candidateId });
  });

  it("refuses the current version when a step that already ran was changed or moved", async () => {
    const fx = await workspace();
    const { published, runId } = await failedRun(fx);
    const changes = [
      chain(action("note", "add_note", { body: "Different" }), email, goodMove),
      chain(note, goodMove),
      chain(note, goodMove, email),
      chain(note, action("extra", "add_tag", { label: "new" }), email, goodMove),
    ];
    for (const graph of changes) {
      await publish(fx, graph, published.workflowId);
      await expect(retryRunWithCurrentVersion(actorFor(fx), { runId })).rejects.toThrow("refusal.changedBefore");
    }
    expect(await retriesOf(runId)).toHaveLength(0);
  });

  it("makes one new run when two people retry at once", async () => {
    const fx = await workspace();
    for (let round = 0; round < 4; round += 1) {
      const { runId } = await failedRun(fx, chain(note, badMove));
      const settled = await Promise.allSettled([
        retryRunWithCurrentVersion(actorFor(fx), { runId }),
        retryRunWithCurrentVersion(actorFor(fx), { runId }),
        retryRunWithCurrentVersion(actorFor(fx), { runId }),
      ]);
      expect(settled.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(await retriesOf(runId)).toHaveLength(1);
    }
  });

  it("queues a same-version retry once, and not after a retry on the current version", async () => {
    const fx = await workspace();
    const published = await publish(fx, chain(note, email));
    const target = await person(fx);
    const runId = await start(fx, published, target);
    // A retryable failure waits and tries again on its own; end it.
    await run(runId, { email: "failed" });
    await db.update(workflowNodeExecutions).set({ retryable: true }).where(eq(workflowNodeExecutions.runId, runId));

    const settled = await Promise.allSettled([
      retryRun(actorFor(fx), { runId }),
      retryRun(actorFor(fx), { runId }),
    ]);
    expect(settled.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const outcome = await run(runId);
    expect(outcome.calls).toEqual(["email"]);
    expect(await notes(target.candidateId)).toHaveLength(1);
    expect(await emails(fx)).toHaveLength(1);

    const second = await start(fx, published, await person(fx));
    await run(second, { email: "failed" });
    await db.update(workflowNodeExecutions).set({ retryable: true }).where(eq(workflowNodeExecutions.runId, second));
    await retryRunWithCurrentVersion(actorFor(fx), { runId: second });
    await expect(retryRun(actorFor(fx), { runId: second })).rejects.toThrow("refusal.alreadyRetried");
  });

  it("never retries or replays a step whose outcome is unknown", async () => {
    const fx = await workspace();
    const published = await publish(fx, chain(note, email));
    const runId = await start(fx, published, await person(fx));
    await run(runId, { email: "uncertain" });
    expect((await rowOf(runId)).logicalStatus).toBe("uncertain");

    await expect(retryRun(actorFor(fx), { runId })).rejects.toThrow("refusal.uncertain");
    await expect(retryRunWithCurrentVersion(actorFor(fx), { runId })).rejects.toThrow("refusal.uncertain");
    await expect(replayRunFromStep({ actor: actorFor(fx), id: runId, stepIndex: 2 })).rejects.toThrow("refusal.uncertain");
    expect(await retriesOf(runId)).toHaveLength(0);
    const detail = await getRunDetail(actorFor(fx), runId);
    expect(detail.retry.current).toEqual({ allowed: false, reason: "uncertain" });
    expect(detail.steps.at(-1)!.error).toEqual({ code: "PROVIDER_TIMEOUT", category: null });
  });

  it("does not replay a failed run past a step that already happened", async () => {
    const fx = await workspace();
    const carryOn = { ...badMove, failurePolicy: "continue" as const };
    const published = await publish(fx, chain(carryOn, email, action("last", "move_stage", { toStageName: "Nope" })));
    const runId = await start(fx, published, await person(fx));
    await run(runId);
    expect((await rowOf(runId)).logicalStatus).toBe("failed");
    await expect(replayRunFromStep({ actor: actorFor(fx), id: runId, stepIndex: 1 })).rejects.toThrow("refusal.effectRepeats");
  });

  it("asks for approval again when what it covered changed", async () => {
    const fx = await workspace();
    const approval: WorkflowNode = { id: "ok", type: "approval", eligibleActorIds: [fx.userId], rule: "any" };
    const published = await publish(fx, chain(approval, email, badMove));
    const target = await person(fx);
    const runId = await start(fx, published, target);
    await run(runId);
    const [pending] = await listPendingWorkflowApprovals({ actor: actorFor(fx) });
    expect(pending!.candidateName).toBe("Zelda Quimby");
    expect((await listPendingWorkflowApprovals({ actor: outsider(fx) }))[0]!.candidateName).toBeNull();
    await resolveWorkflowApproval({ workspaceId: fx.workspaceId, actorId: fx.userId, decision: "approved", runId });
    expect((await rowOf(runId)).logicalStatus).toBe("failed");

    await publish(fx, chain(approval, email, goodMove), published.workflowId);
    const retry = await retryRunWithCurrentVersion(actorFor(fx), { runId });
    const waiting = await run(retry.id);
    expect(waiting.status).toBe("waiting");
    expect(waiting.calls).toEqual([]);
    await resolveWorkflowApproval({ workspaceId: fx.workspaceId, actorId: fx.userId, decision: "approved", runId: retry.id });
    expect((await rowOf(retry.id)).logicalStatus).toBe("succeeded");
    expect(await emails(fx)).toHaveLength(1);
  });

  it("does not write to a candidate who withdrew between the failure and the retry", async () => {
    const fx = await workspace();
    const published = await publish(fx, chain(note, email));
    const target = await person(fx);
    const runId = await start(fx, published, target);
    await run(runId, { email: "failed" });
    await db.insert(activityEvents).values({
      workspaceId: fx.workspaceId,
      entityType: "application",
      entityId: target.applicationId,
      type: "application.withdrawn",
      metadata: { via: "candidate" },
    });

    const retry = await retryRunWithCurrentVersion(actorFor(fx), { runId });
    expect(await run(retry.id)).toMatchObject({ status: "stopped", code: "CANDIDATE_WITHDREW", calls: [] });
    expect(await emails(fx)).toHaveLength(0);
  });

  it("follows a merged candidate on the current version only", async () => {
    const fx = await workspace();
    const published = await publish(fx, chain(note, email));
    const target = await person(fx);
    const [kept] = await db
      .insert(candidates)
      .values({ workspaceId: fx.workspaceId, firstName: "Survivor", lastName: "Quimby", email: `survivor-${randomUUID()}@example.test` })
      .returning();
    const survivor = { candidateId: kept!.id };
    const runId = await start(fx, published, target);
    await run(runId, { email: "failed" });
    await db.update(workflowNodeExecutions).set({ retryable: true }).where(eq(workflowNodeExecutions.runId, runId));
    // What a merge leaves behind.
    await db.update(candidates).set({ deletedAt: new Date(), mergedIntoId: survivor.candidateId }).where(eq(candidates.id, target.candidateId));
    await db.update(applications).set({ candidateId: survivor.candidateId }).where(eq(applications.id, target.applicationId));
    await db.update(workflowRuns).set({ candidateId: survivor.candidateId }).where(eq(workflowRuns.id, runId));

    await expect(retryRun(actorFor(fx), { runId })).rejects.toThrow("refusal.recordMerged");
    const retry = await retryRunWithCurrentVersion(actorFor(fx), { runId });
    expect(retry.candidateId).toBe(survivor.candidateId);
    expect(JSON.stringify([retry.triggerPayload, retry.contextSnapshot])).not.toContain(target.candidateId);
    expect((await run(retry.id)).status).toBe("succeeded");
    const [sent] = await emails(fx);
    expect(JSON.stringify(sent!.payload)).toContain(survivor.candidateId);
  });

  it("names nobody who was anonymized or erased, and retries nothing about them", async () => {
    const fx = await workspace();
    const { target, runId } = await failedRun(fx);
    expect(JSON.stringify(await listRuns(actorFor(fx)))).toContain("Zelda");

    await db.update(applications).set({ status: "rejected" }).where(eq(applications.id, target.applicationId));
    expect(await anonymizeCandidateForRetention(target.candidateId, fx.workspaceId, 0)).toBe("anonymized");
    const list = await listRuns(actorFor(fx));
    expect(list.items[0]!.subject).toEqual({ kind: "removed" });
    const detail = await getRunDetail(actorFor(fx), runId);
    expect(JSON.stringify([list, detail])).not.toContain("Zelda");
    expect(detail.retry.current).toEqual({ allowed: false, reason: "recordGone" });
    await expect(retryRunWithCurrentVersion(actorFor(fx), { runId })).rejects.toThrow("refusal.recordGone");
    expect(await retriesOf(runId)).toHaveLength(0);

    // As erasure leaves a run: no ids, no payload.
    await db
      .update(workflowRuns)
      .set({ candidateId: null, applicationId: null, triggerPayload: {}, contextSnapshot: null })
      .where(eq(workflowRuns.id, runId));
    expect((await listRuns(actorFor(fx))).items[0]!.subject).toEqual({ kind: "removed" });
    await expect(retryRunWithCurrentVersion(actorFor(fx), { runId })).rejects.toThrow("refusal.recordGone");
  });

  it("names nothing outside the viewer's access and lets them do nothing to it", async () => {
    const fx = await workspace();
    const { target, runId } = await failedRun(fx);
    const actor = outsider(fx);

    const list = await listAttention(actor);
    expect(list.items[0]!.subject).toEqual({ kind: "restricted" });
    const detail = await getRunDetail(actor, runId);
    expect(JSON.stringify([list, detail])).not.toMatch(/Zelda|Quimby|Fixture job/);
    expect(JSON.stringify(detail)).not.toContain(target.candidateId);
    expect((await listRuns(actor, { candidateId: target.candidateId })).items).toEqual([]);
    await expect(retryRunWithCurrentVersion(actor, { runId })).rejects.toThrow("refusal.outsideAccess");
    await expect(replayRunFromStep({ actor, id: runId, stepIndex: 3 })).rejects.toThrow("refusal.outsideAccess");
    expect(await acknowledgeRuns(actor, [runId])).toEqual([]);
    expect((await listRuns(actorFor(fx), { candidateId: target.candidateId })).items).toHaveLength(1);
  });

  it("keeps workspaces apart", async () => {
    const fx = await workspace();
    const other = await workspace();
    const { published, target, runId } = await failedRun(fx);
    const stranger = actorFor(other);

    expect((await listRuns(stranger)).items).toEqual([]);
    expect((await listRuns(stranger, { workflowId: published.workflowId })).items).toEqual([]);
    expect((await listRuns(stranger, { candidateId: target.candidateId })).items).toEqual([]);
    expect((await listAttention(stranger)).items).toEqual([]);
    expect(await countAttention(stranger)).toBe(0);
    expect((await listWorkflowStats(stranger)).map((row) => row.id)).not.toContain(published.workflowId);
    await expect(getRunDetail(stranger, runId)).rejects.toThrow("runNotFound");
    await expect(retryRun(stranger, { runId })).rejects.toThrow("runNotFound");
    await expect(retryRunWithCurrentVersion(stranger, { runId })).rejects.toThrow("runNotFound");
    expect(await acknowledgeRuns(stranger, [runId])).toEqual([]);
    expect(await bulkRetry(stranger, { runIds: [runId], mode: "current" })).toEqual([
      { runId, status: "skipped", reason: "runNotFound" },
    ]);
    expect((await rowOf(runId)).acknowledgedAt).toBeNull();
  });

  it("refuses every function without the permission", async () => {
    const fx = await workspace();
    const { runId } = await failedRun(fx);
    const actor = actorFor(fx, { permissions: ["candidates:view"] });
    for (const call of [
      () => listRuns(actor),
      () => listAttention(actor),
      () => countAttention(actor),
      () => listWorkflowStats(actor),
      () => getRunDetail(actor, runId),
      () => acknowledgeRuns(actor, [runId]),
      () => retryRun(actor, { runId }),
      () => retryRunWithCurrentVersion(actor, { runId }),
      () => bulkRetry(actor, { runIds: [runId], mode: "current" }),
      () => replayRunFromStep({ actor, id: runId, stepIndex: 1 }),
    ]) {
      await expect(call()).rejects.toThrow("Automations permission required.");
    }
  });

  it("gives one result per run in bulk and writes one audit entry", async () => {
    const fx = await workspace();
    const { runId } = await failedRun(fx);
    const published = await publish(fx, chain(note));
    const fine = await start(fx, published, await person(fx, "Fine"));
    await run(fine);
    session.actor = actorFor(fx);

    const response = await bulkRetryAction({ runIds: [runId, fine, runId], mode: "current" });
    if (!response.ok) throw new Error(response.error);
    expect(response.result.counts).toEqual({ done: 1, skipped: 1, failed: 0 });
    expect(response.result.items.map((item) => [item.id, item.status, item.reason])).toEqual([
      [runId, "done", undefined],
      [fine, "skipped", "refusal.notFailed"],
    ]);
    expect(response.result.items[0]!.label).toBe("Welcome · Zelda Quimby");
    const entries = await db.select().from(auditLogs).where(eq(auditLogs.workspaceId, fx.workspaceId));
    expect(entries.filter((entry) => entry.action.startsWith("automation."))).toHaveLength(1);
    await expect(bulkRetry(actorFor(fx), { runIds: Array.from({ length: 101 }, () => randomUUID()), mode: "same" })).rejects.toThrow("bulkLimit");
  });

  it("never shows what a stored error message carried", async () => {
    const fx = await workspace();
    const { runId } = await failedRun(fx);
    // As a failed query or an AI answer left it in rows written earlier.
    const raw = 'Failed query: update "candidates"\nparams: canary-person@example.test,Canary Surname';
    await db.update(workflowRuns).set({ error: raw }).where(eq(workflowRuns.id, runId));
    await db
      .update(workflowNodeExecutions)
      .set({ errorCode: raw, errorDetails: { message: raw, category: raw } })
      .where(eq(workflowNodeExecutions.runId, runId));
    await db.update(workflowNodeAttempts).set({ errorCode: raw }).where(eq(workflowNodeAttempts.workspaceId, fx.workspaceId));
    session.actor = actorFor(fx);

    const detail = await getRunDetail(actorFor(fx), runId);
    const api = await getRunAction(runId);
    const shown = [await listRuns(actorFor(fx)), await listAttention(actorFor(fx)), detail, api, await listRunsAction({})];
    expect(api.ok).toBe(true);
    expect(JSON.stringify(shown)).not.toMatch(/canary|params:/i);
    expect(detail.steps.at(-1)!.error).toEqual({ code: "ACTION_FAILED", category: "ACTION_FAILED" });

    const retry = await retryRunWithCurrentVersion(actorFor(fx), { runId });
    const copied = await db.select().from(workflowNodeExecutions).where(eq(workflowNodeExecutions.runId, retry.id));
    expect(JSON.stringify(copied)).not.toMatch(/canary/i);
  });

  it("takes failures off the list once, with who and when", async () => {
    const fx = await workspace();
    const { runId } = await failedRun(fx);
    expect(await countAttention(actorFor(fx))).toBe(1);
    expect(await acknowledgeRuns(actorFor(fx), [runId])).toEqual([runId]);
    expect(await acknowledgeRuns(actorFor(fx), [runId])).toEqual([]);
    expect(await countAttention(actorFor(fx))).toBe(0);
    expect((await listAttention(actorFor(fx))).items).toEqual([]);
    const [item] = (await listRuns(actorFor(fx), { state: "failed" })).items;
    expect(item!.acknowledged).toMatchObject({ byName: expect.stringMatching(/^Fixture/), at: expect.any(String) });
  });

  it("pages every run once, even with timestamps a microsecond apart", async () => {
    const fx = await workspace();
    const published = await publish(fx, chain(note));
    await db.execute(sql`
      insert into workflow_runs (workspace_id, workflow_id, version_id, trigger_event, engine_version, logical_status, status, started_at)
      select ${fx.workspaceId}, ${published.workflowId}::uuid, ${published.versionId}::uuid, 'application.created', 2, 'succeeded', 'succeeded',
        date_trunc('second', now()) - ((i / 3) * interval '1 microsecond')
      from generate_series(1, 127) i`);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await listRuns(actorFor(fx), { cursor, limit: 1_000 });
      expect(page.items.length).toBeLessThanOrEqual(50);
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(127);
    expect(new Set(seen).size).toBe(127);
    const today = new Date().toISOString().slice(0, 10);
    expect((await listRuns(actorFor(fx), { from: today, to: today })).items).toHaveLength(50);
    expect((await listRuns(actorFor(fx), { to: "2000-01-01" })).items).toEqual([]);
    const order = await db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, published.workflowId)).orderBy(asc(workflowRuns.startedAt));
    expect(order).toHaveLength(127);
  });
});
