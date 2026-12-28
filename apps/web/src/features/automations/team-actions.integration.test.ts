import { randomUUID } from "node:crypto";

import { and, desc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  activityEvents,
  applications,
  candidates,
  customRoles,
  db,
  emailOutbox,
  evaluationCriteria,
  evaluationRubrics,
  interviewFeedbackRequests,
  interviewInvitations,
  interviewParticipants,
  interviews,
  jobHiringTeam,
  member,
  notifications,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowNodeExecutions,
  workflowRotationCursors,
  workflowRuns,
  workspaceAutomationPolicies,
} from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";
import { addMember, removeUsers } from "@/test-support/member-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));
vi.mock("@/lib/email/outbox-processor", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email/outbox-processor")>()),
  // Queued, never delivered: no provider in this suite.
  processEmailOutbox: vi.fn(async () => undefined),
}));

import { transitionApplications, type ApplicationTransition } from "@/features/applications/transitions";
import { cancelDelivery } from "@/features/email-outbox/service";

import { semanticGraphHash } from "./definition/hash";
import type { Binding, WorkflowGraphV2, WorkflowNode } from "./definition/schema-v2";
import { createRegistryActionAdapter, runWorkflowV2, type ActionExecutionRequest } from "./runtime/worker";
import type { ActionType, WorkflowEvent } from "./schema";

type Step = Exclude<WorkflowNode, { type: "trigger" | "end" }>;
type Target = { applicationId: string; candidateId: string };

const literal = (value: unknown) => ({ kind: "literal" as const, value: value as string });
const action = (type: ActionType, input: Record<string, unknown>, id = "step"): Step => ({
  id,
  type: "action",
  actionType: type,
  toolVersion: 1,
  failurePolicy: "stop",
  input: Object.fromEntries(Object.entries(input).map(([key, value]) => [key, literal(value)])),
});

describe.skipIf(!runPipelineIntegration)("team automation steps (database)", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  let ana: string;
  let bo: string;
  let cy: string;
  /** Sees only assigned jobs, and is on none. */
  let outsider: string;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    await db.insert(member).values([
      { id: `member-${fx.userId}`, organizationId: fx.workspaceId, userId: fx.userId, role: "owner", createdAt: new Date() },
      { id: `member-${other.userId}`, organizationId: other.workspaceId, userId: other.userId, role: "owner", createdAt: new Date() },
    ]);
    await db.insert(customRoles).values([
      {
        workspaceId: fx.workspaceId,
        key: "interviewer_only",
        name: "Interviewer",
        permissions: ["candidates:view", "interviews:view", "interviews:feedback"],
      },
      {
        workspaceId: fx.workspaceId,
        key: "assigned_only",
        name: "Assigned",
        permissions: ["candidates:view", "interviews:feedback"],
        scope: { jobAccess: "assigned" },
      },
    ]);
    [ana, bo, cy] = await Promise.all(["ana", "bo", "cy"].map((label) => addMember(fx.workspaceId, "owner", label)));
    outsider = await addMember(fx.workspaceId, "assigned_only", "outsider");
    await db.insert(workspaceAutomationPolicies).values({
      workspaceId: fx.workspaceId,
      maxRunsPerMinute: 10_000,
      maxExternalActionsPerMinute: 10_000,
    });
  });

  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
    await removeUsers([ana, bo, cy, outsider]);
  });

  beforeEach(async () => {
    await db.delete(jobHiringTeam).where(eq(jobHiringTeam.workspaceId, fx.workspaceId));
  });

  const onTeam = (...userIds: string[]) =>
    db.insert(jobHiringTeam).values(userIds.map((userId) => ({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId })));

  const newTarget = () => fx.addApplication({ stageId: fx.stages.screening!.id });

  const payloadFor = (target: Target) => ({
    application: { id: target.applicationId, candidateId: target.candidateId, jobId: fx.jobId },
  });

  async function publish(steps: Step[], event: WorkflowEvent = "application.created", creator = fx.userId) {
    const graph: WorkflowGraphV2 = {
      schemaVersion: 2,
      entryNodeId: "trigger",
      nodes: [{ id: "trigger", type: "trigger", event }, ...steps, { id: "done", type: "end", result: "completed" }],
      edges: [
        { id: "e_t", source: "trigger", port: "next", target: steps[0]!.id },
        ...steps.map((step, index) => ({
          id: `e_${step.id}`,
          source: step.id,
          port: step.type === "delay" ? "elapsed" : "success",
          target: steps[index + 1]?.id ?? "done",
        })),
      ],
    };
    const recipe = { trigger: { event }, conditions: [], actions: [] };
    const [workflow] = await db
      .insert(workflowDefinitions)
      .values({ workspaceId: fx.workspaceId, name: "Team", triggerEvent: event, createdById: creator, engineVersion: 2, ...recipe })
      .returning();
    const [version] = await db
      .insert(workflowDefinitionVersions)
      .values({
        workspaceId: fx.workspaceId,
        workflowId: workflow!.id,
        name: "Team",
        version: 1,
        schemaVersion: 2,
        graph,
        contentHash: semanticGraphHash(graph),
        publishedAt: new Date(),
        createdById: creator,
        triggerEvent: event,
        ...recipe,
      })
      .returning();
    const start = async (payload: Record<string, unknown>, replayOfRunId?: string) => {
      const [run] = await db
        .insert(workflowRuns)
        .values({
          workspaceId: fx.workspaceId,
          workflowId: workflow!.id,
          triggerEvent: event,
          triggerPayload: payload,
          // Held: the database is shared, and another suite's scheduler takes a
          // due run before this one has changed what the step should find.
          nextAttemptAt: new Date(Date.now() + 86_400_000),
          engineVersion: 2,
          versionId: version!.id,
          logicalStatus: "queued",
          cursorNodeId: graph.entryNodeId,
          contextSnapshot: payload,
          replayOfRunId,
        })
        .returning();
      return run!.id;
    };
    return { workflowId: workflow!.id, start };
  }

  const runOf = async (runId: string) =>
    (await db.select().from(workflowRuns).where(eq(workflowRuns.id, runId)))[0]!;
  const stepOf = async (runId: string, nodeId = "step") =>
    (
      await db
        .select()
        .from(workflowNodeExecutions)
        .where(and(eq(workflowNodeExecutions.runId, runId), eq(workflowNodeExecutions.nodeId, nodeId)))
    )[0];
  const outputOf = async (runId: string) => (await stepOf(runId))?.output as Record<string, unknown>;
  const wake = (runId: string) =>
    db.update(workflowRuns).set({ nextAttemptAt: new Date(Date.now() - 1_000) }).where(eq(workflowRuns.id, runId));

  /** Runs it, or waits for another suite's scheduler, which shares the database and may take it. */
  async function go(runId: string) {
    await wake(runId);
    const outcome = await runWorkflowV2(runId);
    if (outcome.status !== "not_claimed") return;
    await vi.waitFor(async () => expect(["queued", "running"]).not.toContain((await runOf(runId)).logicalStatus), 5_000);
  }

  async function run(steps: Step[], target: Target, event?: WorkflowEvent, payload?: Record<string, unknown>) {
    const workflow = await publish(steps, event);
    const runId = await workflow.start(payload ?? payloadFor(target));
    await go(runId);
    return runId;
  }

  /** The effect happens, then its receipt is lost and the worker tries again. */
  async function runLosingTheReceipt(runId: string) {
    const real = createRegistryActionAdapter();
    const outputs: unknown[] = [];
    let lost = false;
    const execute = async (request: ActionExecutionRequest) => {
      const outcome = await real.execute(request);
      outputs.push(outcome);
      if (lost) return outcome;
      lost = true;
      return { status: "failed" as const, code: "RECEIPT_LOST", retryable: true };
    };
    await wake(runId);
    await runWorkflowV2(runId, { actionAdapter: { execute } });
    await wake(runId);
    await runWorkflowV2(runId, { actionAdapter: { execute } });
    return outputs as { status: string; output?: Record<string, unknown> }[];
  }

  /** The same step executed by two workers at the same instant. */
  async function twice(node: Step, workflowId: string, target: Target) {
    const adapter = createRegistryActionAdapter();
    const [workflow] = await db.select().from(workflowDefinitions).where(eq(workflowDefinitions.id, workflowId));
    const runId = randomUUID();
    const request = {
      workspaceId: fx.workspaceId,
      runId,
      workflowId,
      actorUserId: workflow!.createdById!,
      triggerEvent: "application.created" as const,
      triggerPayload: payloadFor(target),
      node: node as Extract<WorkflowNode, { type: "action" }>,
      input: Object.fromEntries(
        Object.entries((node as Extract<WorkflowNode, { type: "action" }>).input).map(([key, binding]) => [
          key,
          (binding as Extract<Binding, { kind: "literal" }>).value,
        ]),
      ),
      effectKey: `workflow:${runId}:node:${node.id}`,
      signal: new AbortController().signal,
    };
    return Promise.all([adapter.execute(request), adapter.execute(request)]);
  }

  const ownerOf = async (target: Target) =>
    (await db.select({ ownerId: applications.ownerId }).from(applications).where(eq(applications.id, target.applicationId)))[0]!
      .ownerId;
  const ownerChanges = (target: Target) =>
    db
      .select()
      .from(activityEvents)
      .where(and(eq(activityEvents.entityId, target.applicationId), eq(activityEvents.type, "application.owner_changed")));
  const requestsOf = (target: Target) =>
    db.select().from(interviewFeedbackRequests).where(eq(interviewFeedbackRequests.applicationId, target.applicationId));
  const noticesFor = (userId: string, type: string) =>
    db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, userId), eq(notifications.type, type)))
      .orderBy(desc(notifications.createdAt));
  const invitationsOf = (target: Target) =>
    db.select().from(interviewInvitations).where(eq(interviewInvitations.applicationId, target.applicationId));
  const mailFor = async (invitationId: string) =>
    db
      .select()
      .from(emailOutbox)
      .where(and(eq(emailOutbox.kind, "interview.invitation"), sql`${emailOutbox.payload}->>'invitationId' = ${invitationId}`));

  describe("assign owner", () => {
    const step = (input: Record<string, unknown> = {}) =>
      action("assign_owner", { pool: "members", members: [ana, bo, cy], ...input });

    it("takes turns, and leaves an owned application alone", async () => {
      const workflow = await publish([step()]);
      const targets = [await newTarget(), await newTarget(), await newTarget(), await newTarget()];
      for (const target of targets) await go(await workflow.start(payloadFor(target)));
      expect(await Promise.all(targets.map(ownerOf))).toEqual([ana, bo, cy, ana]);
      const again = await workflow.start(payloadFor(targets[0]!));
      await go(again);
      expect(await outputOf(again)).toMatchObject({ assigned: false, ownerId: ana, skipped: "already_owned" });
      expect((await noticesFor(bo, "application.assigned")).length).toBeGreaterThan(0);
    });

    it("gives the least loaded member, and reassigns only when asked to", async () => {
      const busy = await newTarget();
      await db.update(applications).set({ ownerId: ana }).where(eq(applications.id, busy.applicationId));
      await db.update(applications).set({ ownerId: null }).where(and(eq(applications.workspaceId, fx.workspaceId), eq(applications.ownerId, bo)));
      await db.update(applications).set({ ownerId: null }).where(and(eq(applications.workspaceId, fx.workspaceId), eq(applications.ownerId, cy)));
      await onTeam(ana, bo);
      const target = await newTarget();
      await run([action("assign_owner", { strategy: "least_loaded" })], target);
      expect(await ownerOf(target)).toBe(bo);
      await run([action("assign_owner", { strategy: "least_loaded", onlyIfUnowned: false })], busy);
      expect(await ownerOf(busy)).not.toBe(ana);
    });

    it("never splits a turn between two workers, and keeps the turn order under load", async () => {
      const workflow = await publish([step()]);
      const targets = await Promise.all(Array.from({ length: 6 }, newTarget));
      const runs = await Promise.all(targets.map((target) => workflow.start(payloadFor(target))));
      await Promise.all(runs.map(wake));
      await Promise.all(runs.flatMap((runId) => [runWorkflowV2(runId), runWorkflowV2(runId)]));
      const owners = await Promise.all(targets.map(ownerOf));
      for (const userId of [ana, bo, cy]) expect(owners.filter((owner) => owner === userId)).toHaveLength(2);
    });

    it("returns the same person when the step is repeated", async () => {
      const target = await newTarget();
      const workflow = await publish([step({ onlyIfUnowned: false })]);
      const outputs = await runLosingTheReceipt(await workflow.start(payloadFor(target)));
      expect(outputs).toHaveLength(2);
      expect(outputs[1]!.output).toEqual(outputs[0]!.output);
      expect(await ownerChanges(target)).toHaveLength(1);

      const raced = await newTarget();
      const [first, second] = await twice(step({ onlyIfUnowned: false }), workflow.workflowId, raced);
      expect(first).toMatchObject({ status: "succeeded" });
      expect(second).toMatchObject({ status: "succeeded", output: (first as { output: unknown }).output });
      expect(await ownerChanges(raced)).toHaveLength(1);
    });

    it("skips inactive members and members without access to the job, and explains an empty pool", async () => {
      await db.update(member).set({ status: "suspended" }).where(eq(member.userId, ana));
      try {
        const target = await newTarget();
        await run([step({ members: [ana, outsider, other.userId, bo] })], target);
        expect(await ownerOf(target)).toBe(bo);

        const nobody = await newTarget();
        const runId = await run([step({ members: [ana, outsider] })], nobody);
        expect(await runOf(runId)).toMatchObject({ logicalStatus: "succeeded" });
        expect(await outputOf(runId)).toMatchObject({ assigned: false, ownerId: null, skipped: "no_eligible_member" });
        expect(await ownerOf(nobody)).toBeNull();
      } finally {
        await db.update(member).set({ status: "active" }).where(eq(member.userId, ana));
      }
    });

    it("keeps one rotation per workflow step", async () => {
      const workflow = await publish([step()]);
      await go(await workflow.start(payloadFor(await newTarget())));
      const cursors = await db
        .select()
        .from(workflowRotationCursors)
        .where(eq(workflowRotationCursors.workflowId, workflow.workflowId));
      expect(cursors).toMatchObject([{ workspaceId: fx.workspaceId, nodeId: "step", lastUserId: ana }]);
    });
  });

  describe("request feedback", () => {
    it("asks the hiring team once, without touching an open request", async () => {
      await onTeam(ana, bo, outsider);
      const target = await newTarget();
      const steps = [action("request_feedback", { dueInDays: 5, note: "Look at the portfolio" })];
      const first = await run(steps, target);
      // `outsider` is on the team, so the assigned scope reaches this job.
      expect(await outputOf(first)).toMatchObject({ requested: 3, alreadyOpen: 0 });
      const rows = await requestsOf(target);
      expect(rows.map((row) => row.userId).sort()).toEqual([ana, bo, outsider].sort());
      const due = rows[0]!.dueAt.getTime() - Date.now();
      expect(Math.round(due / 86_400_000)).toBe(5);

      const second = await run(steps, target);
      expect(await outputOf(second)).toMatchObject({ requested: 0, alreadyOpen: 3, skipped: "already_requested" });
      expect((await requestsOf(target)).map((row) => row.updatedAt)).toEqual(rows.map((row) => row.updatedAt));
    });

    it("does not ask again who already owes feedback on an interview", async () => {
      const target = await newTarget();
      const [interview] = await db
        .insert(interviews)
        .values({
          workspaceId: fx.workspaceId,
          applicationId: target.applicationId,
          candidateId: target.candidateId,
          jobId: fx.jobId,
          interviewerId: ana,
          title: "Screen",
          type: "screening",
          scheduledAt: new Date(Date.now() - 86_400_000),
        })
        .returning({ id: interviews.id });
      await db.insert(interviewFeedbackRequests).values({
        workspaceId: fx.workspaceId,
        interviewId: interview!.id,
        userId: ana,
        dueAt: new Date(Date.now() + 86_400_000),
      });
      const runId = await run([action("request_feedback", { reviewers: "members", members: [ana, bo] })], target);
      expect(await outputOf(runId)).toMatchObject({ requested: 1, alreadyOpen: 1 });
    });

    it("leaves out reviewers without access, and may ask the workflow's creator", async () => {
      const target = await newTarget();
      const runId = await run(
        [action("request_feedback", { reviewers: "members", members: [outsider, other.userId, fx.userId] })],
        target,
      );
      expect(await outputOf(runId)).toMatchObject({ requested: 1, noAccess: 2 });
      expect((await requestsOf(target)).map((row) => row.userId)).toEqual([fx.userId]);
    });

    it("asks the interview panel without its observers", async () => {
      const target = await newTarget();
      const [interview] = await db
        .insert(interviews)
        .values({
          workspaceId: fx.workspaceId,
          applicationId: target.applicationId,
          candidateId: target.candidateId,
          jobId: fx.jobId,
          interviewerId: ana,
          title: "Panel",
          type: "technical",
          scheduledAt: new Date(Date.now() + 86_400_000),
        })
        .returning({ id: interviews.id });
      await db.insert(interviewParticipants).values([
        { workspaceId: fx.workspaceId, interviewId: interview!.id, userId: bo, role: "interviewer" },
        { workspaceId: fx.workspaceId, interviewId: interview!.id, userId: cy, role: "observer" },
      ]);
      await run([action("request_feedback", { reviewers: "interview_panel" })], target);
      expect((await requestsOf(target)).map((row) => row.userId).sort()).toEqual([ana, bo].sort());

      const none = await run([action("request_feedback", { reviewers: "interview_panel" })], await newTarget());
      expect(await outputOf(none)).toMatchObject({ skipped: "no_interview" });
    });

    it("asks once when repeated or raced", async () => {
      const step = action("request_feedback", { reviewers: "members", members: [ana, bo] });
      const target = await newTarget();
      const workflow = await publish([step]);
      const outputs = await runLosingTheReceipt(await workflow.start(payloadFor(target)));
      expect(outputs[1]!.output).toEqual(outputs[0]!.output);
      expect(await requestsOf(target)).toHaveLength(2);

      const raced = await newTarget();
      const results = await twice(step, workflow.workflowId, raced);
      expect(results.map((result) => result.status)).toEqual(["succeeded", "succeeded"]);
      expect(await requestsOf(raced)).toHaveLength(2);
    });

    it("does not ask about a closed application", async () => {
      const target = await fx.addApplication({ stageId: fx.stages.screening!.id, status: "withdrawn" });
      const runId = await run([action("request_feedback", { reviewers: "members", members: [ana] })], target);
      expect(await outputOf(runId)).toMatchObject({ skipped: "application_closed" });
      expect(await requestsOf(target)).toHaveLength(0);
    });

    it("keeps private criteria out of the note of who may not read them", async () => {
      const [rubric] = await db
        .insert(evaluationRubrics)
        .values({ workspaceId: fx.workspaceId, jobId: fx.jobId, version: 90, status: "draft", configHash: "aut5" })
        .returning({ id: evaluationRubrics.id });
      await db.insert(evaluationCriteria).values({
        rubricId: rubric!.id,
        key: "private-zebra",
        label: "Zebracorn pedigree",
        type: "custom",
        weight: 1,
        isPrivate: true,
      });
      const plain = await addMember(fx.workspaceId, "interviewer_only", "plain");
      try {
        const target = await newTarget();
        const note = "Check the zebracorn pedigree";
        await run([action("request_feedback", { reviewers: "members", members: [ana, plain], note })], target);
        const rows = await requestsOf(target);
        expect(rows.find((row) => row.userId === ana)?.note).toBe(note);
        expect(rows.find((row) => row.userId === plain)?.note).toBeNull();
        expect((await noticesFor(plain, "feedback.requested"))[0]?.body).not.toContain("ebracorn");

        const runId = await run([action("notify_team", { members: [ana, plain], title: "Check the Zebracorn pedigree" })], target);
        expect(await outputOf(runId)).toMatchObject({ notified: 1, withheld: 1 });
        expect(await noticesFor(plain, "automation.team_notice")).toHaveLength(0);
      } finally {
        await db.delete(evaluationRubrics).where(eq(evaluationRubrics.id, rubric!.id));
        await removeUsers([plain]);
      }
    });
  });

  describe("notify team", () => {
    const step = (input: Record<string, unknown>) =>
      action("notify_team", { title: "Decide on {{candidate_first_name}}", ...input });
    const about = async (target: Target, userId: string) =>
      (await noticesFor(userId, "automation.team_notice")).filter((row) => row.href?.includes(target.candidateId));

    it("tells the owner, the team and named members, each only with access", async () => {
      await onTeam(bo);
      const target = await newTarget();
      await db.update(applications).set({ ownerId: ana }).where(eq(applications.id, target.applicationId));
      const runId = await run([step({ toOwner: true, toJobTeam: true, members: [cy, outsider, other.userId] })], target);
      expect(await outputOf(runId)).toMatchObject({ notified: 3, noAccess: 1, withheld: 0 });
      for (const userId of [ana, bo, cy]) expect(await about(target, userId)).toHaveLength(1);
      expect((await about(target, ana))[0]!.title).toBe("Decide on Fixture");
      expect(await about(target, outsider)).toHaveLength(0);
      expect(await noticesFor(other.userId, "automation.team_notice")).toHaveLength(0);
    });

    it("keeps offer terms from who does not manage offers", async () => {
      const plain = await addMember(fx.workspaceId, "interviewer_only", "plain-offer");
      try {
        const target = await newTarget();
        const runId = await run([step({ members: [ana, plain], body: "Salary: {{offer_salary}}" })], target);
        expect(await outputOf(runId)).toMatchObject({ notified: 1, withheld: 1 });
        expect(await noticesFor(plain, "automation.team_notice")).toHaveLength(0);
      } finally {
        await removeUsers([plain]);
      }
    });

    it("tells each person once when repeated or raced", async () => {
      const node = step({ members: [ana, bo] });
      const target = await newTarget();
      const workflow = await publish([node]);
      await runLosingTheReceipt(await workflow.start(payloadFor(target)));
      expect(await about(target, ana)).toHaveLength(1);

      const raced = await newTarget();
      await twice(node, workflow.workflowId, raced);
      expect(await about(raced, ana)).toHaveLength(1);
    });

    it("explains an empty recipient list", async () => {
      const runId = await run([step({ toOwner: true })], await newTarget());
      expect(await outputOf(runId)).toMatchObject({ notified: 0, skipped: "no_recipient" });
    });
  });

  describe("send scheduling link", () => {
    let templateId: string;
    const rules = () => ({
      v: 1 as const,
      type: "technical",
      mode: "video",
      durationMins: 60,
      minNoticeMins: 24 * 60,
      horizonDays: 14,
      groups: [{ mode: "all" as const, userIds: [ana] }],
    });
    const step = () => action("send_scheduling_link", { templateId });

    beforeAll(async () => {
      const { saveTemplate } = await import("@/features/scheduling/templates");
      templateId = (
        await saveTemplate({ workspaceId: fx.workspaceId, actorUserId: fx.userId }, { name: "Screening", rules: rules() })
      ).id;
    });

    it("invites once and emails once, whatever is retried or raced", async () => {
      const target = await newTarget();
      const workflow = await publish([step()]);
      const outputs = await runLosingTheReceipt(await workflow.start(payloadFor(target)));
      expect(outputs[1]!.output).toEqual(outputs[0]!.output);
      const [invitation, ...rest] = await invitationsOf(target);
      expect(rest).toHaveLength(0);
      expect(await mailFor(invitation!.id)).toHaveLength(1);

      const raced = await newTarget();
      const results = await twice(step(), workflow.workflowId, raced);
      expect(results.map((result) => result.status)).toEqual(["succeeded", "succeeded"]);
      expect(await invitationsOf(raced)).toHaveLength(1);
    });

    it("makes no second invitation when the step is repeated after the first was used", async () => {
      const target = await newTarget();
      const workflow = await publish([step()]);
      const adapter = createRegistryActionAdapter();
      const real: ActionExecutionRequest[] = [];
      const held = await workflow.start(payloadFor(target));
      await wake(held);
      await runWorkflowV2(held, {
        actionAdapter: { execute: (request) => (real.push(request), adapter.execute(request)) },
      });
      await db
        .update(interviewInvitations)
        .set({ status: "revoked" })
        .where(eq(interviewInvitations.applicationId, target.applicationId));
      expect(await adapter.execute(real[0]!)).toMatchObject({ status: "succeeded" });
      expect(await invitationsOf(target)).toHaveLength(1);
    });

    it("does not send a second open invitation of the same type", async () => {
      const target = await newTarget();
      await run([step()], target);
      const runId = await run([step()], target);
      expect(await outputOf(runId)).toMatchObject({ created: false, skipped: "already_invited" });
      expect(await invitationsOf(target)).toHaveLength(1);
    });

    it.each(["rejected", "withdrawn", "hired"] as const)("skips a %s application", async (status) => {
      const target = await fx.addApplication({ stageId: fx.stages.screening!.id, status });
      const runId = await run([step()], target);
      expect(await outputOf(runId)).toMatchObject({ created: false, skipped: "application_closed" });
      expect(await invitationsOf(target)).toHaveLength(0);
    });

    it("fails with a fix for a type of another workspace", async () => {
      const runId = await run([action("send_scheduling_link", { templateId: randomUUID() })], await newTarget());
      expect(await runOf(runId)).toMatchObject({ logicalStatus: "failed" });
      expect((await stepOf(runId))?.errorCode).toBe("SCHEDULING_TYPE_GONE");
    });

    const transition = (applicationId: string, change: ApplicationTransition) =>
      transitionApplications({
        workspaceId: fx.workspaceId,
        actor: allowAllActor(fx.userId),
        applicationIds: [applicationId],
        transition: change,
      });

    it("waits for a held rejection and sends nothing when its email is cancelled", async () => {
      const target = await newTarget();
      await transition(target.applicationId, {
        kind: "reject",
        rejection: { reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours: 24 },
      });
      const runId = await run([step()], target);
      expect(await runOf(runId)).toMatchObject({ error: "WAITING_FOR_REJECTION_NOTICE" });
      expect(await stepOf(runId)).toBeUndefined();

      const [email] = await db
        .select()
        .from(emailOutbox)
        .where(and(eq(emailOutbox.kind, "pipeline.rejected"), sql`${emailOutbox.payload}->>'applicationId' = ${target.applicationId}`));
      expect(await cancelDelivery({ workspaceId: fx.workspaceId, id: email!.id })).toEqual({ ok: true });
      const due = new Date(Date.now() - 10 * 60_000);
      await db.update(emailOutbox).set({ updatedAt: new Date(due.getTime() - 60_000) }).where(eq(emailOutbox.id, email!.id));
      await db
        .update(activityEvents)
        .set({ metadata: sql`${activityEvents.metadata} || jsonb_build_object('candidateNoticeAt', ${due.toISOString()}::text)` })
        .where(and(eq(activityEvents.entityId, target.applicationId), eq(activityEvents.type, "application.rejected")));
      await wake(runId);
      await go(runId);
      expect(await runOf(runId)).toMatchObject({ status: "skipped", error: "REJECTION_EMAIL_CANCELLED" });
      expect(await invitationsOf(target)).toHaveLength(0);
    });
  });

  describe("every team step", () => {
    const steps = (): [ActionType, Step][] => [
      ["assign_owner", action("assign_owner", { pool: "members", members: [ana] })],
      ["request_feedback", action("request_feedback", { reviewers: "members", members: [ana] })],
      ["notify_team", action("notify_team", { members: [ana], title: "Hello" })],
      ["send_scheduling_link", action("send_scheduling_link", { templateId: randomUUID() })],
    ];
    const nothingHappened = async (target: Target) => {
      expect(await ownerChanges(target)).toHaveLength(0);
      expect(await requestsOf(target)).toHaveLength(0);
      expect(await invitationsOf(target)).toHaveLength(0);
      expect((await noticesFor(ana, "automation.team_notice")).filter((row) => row.href?.includes(target.candidateId))).toHaveLength(0);
    };

    it.each(["deletedAt", "anonymizedAt"] as const)("does nothing for a candidate with %s", async (column) => {
      for (const [, node] of steps()) {
        const target = await newTarget();
        await db.update(candidates).set({ [column]: new Date() }).where(eq(candidates.id, target.candidateId));
        const runId = await run([node], target);
        expect(await outputOf(runId)).toMatchObject({ skipped: "candidate_unavailable" });
        await nothingHappened(target);
      }
    });

    it("skips, with the reason, a candidate merged since the run started", async () => {
      const { mergeCandidates } = await import("@/features/candidates/merge");
      for (const [, node] of steps()) {
        const duplicate = await newTarget();
        const second = await fx.addJob();
        const survivor = await fx.addApplication({ stageId: second.stages.screening!.id, jobId: second.jobId });
        const workflow = await publish([node]);
        const runId = await workflow.start(payloadFor(duplicate));
        await mergeCandidates({
          workspaceId: fx.workspaceId,
          actorUserId: fx.userId,
          survivorId: survivor.candidateId,
          duplicateId: duplicate.candidateId,
        });
        await go(runId);
        expect((await stepOf(runId))?.errorDetails ?? null).toBeNull();
        expect(await outputOf(runId)).toMatchObject({ skipped: "candidate_merged" });
        await nothingHappened(duplicate);
      }
    });

    it("stops when the creator lost the permission after publishing", async () => {
      for (const [, node] of steps()) {
        const creator = await addMember(fx.workspaceId, "owner", "creator");
        const target = await newTarget();
        const workflow = await publish([node], "application.created", creator);
        const runId = await workflow.start(payloadFor(target));
        await db.update(member).set({ status: "suspended" }).where(eq(member.userId, creator));
        await go(runId);
        expect((await stepOf(runId))?.errorCode).toBe("ACTOR_NOT_AUTHORIZED");
        await nothingHappened(target);
        await removeUsers([creator]);
      }
    });

    it("cannot act on another workspace's records", async () => {
      const foreign = await other.addApplication({ stageId: other.stages.screening!.id });
      for (const [, node] of steps()) {
        const runId = await run([node], foreign, "application.created", {
          application: { id: foreign.applicationId, candidateId: foreign.candidateId, jobId: other.jobId },
        });
        expect((await stepOf(runId))?.errorCode).toBe("INVALID_ACTION_TARGET");
        await nothingHappened(foreign);
      }
    });
  });

  describe("a step that acted, failed and is retried as a new run", () => {
    /** The effect happens, the step is reported failed, and a retry is a new run of the same steps. */
    async function failThenRetry(node: Step) {
      const target = await newTarget();
      const workflow = await publish([node]);
      const first = await workflow.start(payloadFor(target));
      const real = createRegistryActionAdapter();
      await wake(first);
      await runWorkflowV2(first, {
        actionAdapter: {
          execute: async (request) => {
            await real.execute(request);
            return { status: "failed", code: "ACTION_THROW" };
          },
        },
      });
      expect(await runOf(first)).toMatchObject({ logicalStatus: "failed" });
      const retry = await workflow.start(payloadFor(target), first);
      await go(retry);
      expect(await runOf(retry)).toMatchObject({ logicalStatus: "succeeded" });
      return { target, retry };
    }

    it("keeps the owner it assigned", async () => {
      const node = action("assign_owner", { pool: "members", members: [ana, bo], onlyIfUnowned: false });
      const { target, retry } = await failThenRetry(node);
      expect(await ownerChanges(target)).toHaveLength(1);
      expect(await outputOf(retry)).toMatchObject({ assigned: true, ownerId: await ownerOf(target) });
    });

    it("asks nobody twice, even who has answered since", async () => {
      const node = action("request_feedback", { reviewers: "members", members: [ana] });
      const target = await newTarget();
      const workflow = await publish([node]);
      const first = await workflow.start(payloadFor(target));
      await go(first);
      await db
        .update(interviewFeedbackRequests)
        .set({ status: "submitted" })
        .where(eq(interviewFeedbackRequests.applicationId, target.applicationId));
      await go(await workflow.start(payloadFor(target), first));
      expect(await requestsOf(target)).toHaveLength(1);
    });

    it("notifies nobody twice", async () => {
      const { target } = await failThenRetry(action("notify_team", { members: [ana], title: "Once" }));
      const notices = await noticesFor(ana, "automation.team_notice");
      expect(notices.filter((row) => row.href?.includes(target.candidateId))).toHaveLength(1);
    });

    it("makes no second invitation, even after the first was closed", async () => {
      const { saveTemplate } = await import("@/features/scheduling/templates");
      const template = await saveTemplate(
        { workspaceId: fx.workspaceId, actorUserId: fx.userId },
        {
          name: "Retried",
          rules: { v: 1, type: "technical", mode: "video", durationMins: 30, minNoticeMins: 60, horizonDays: 7, groups: [{ mode: "all", userIds: [ana] }] },
        },
      );
      const node = action("send_scheduling_link", { templateId: template.id });
      const target = await newTarget();
      const workflow = await publish([node]);
      const first = await workflow.start(payloadFor(target));
      await go(first);
      await db
        .update(interviewInvitations)
        .set({ status: "revoked" })
        .where(eq(interviewInvitations.applicationId, target.applicationId));
      await go(await workflow.start(payloadFor(target), first));
      expect(await invitationsOf(target)).toHaveLength(1);
    });
  });

  describe("wait until", () => {
    const delay = (until: Binding, offsetMs = 0): Step => ({ id: "wait", type: "delay", mode: "until", until, offsetMs });
    const tag = action("add_tag", { label: "waited" });
    const from = { kind: "trigger" as const, path: "interview.scheduledAt" };
    const start = async (node: Step, at: unknown) => {
      const target = await newTarget();
      const workflow = await publish([node, tag]);
      const runId = await workflow.start({ ...payloadFor(target), interview: { scheduledAt: at } });
      await go(runId);
      return runId;
    };
    const DAY = 86_400_000;

    it("waits until the offset from the date, then goes on", async () => {
      const at = new Date(Date.now() + 10 * DAY);
      const runId = await start(delay(from, -DAY), at.toISOString());
      expect(await runOf(runId)).toMatchObject({ logicalStatus: "waiting" });
      expect((await stepOf(runId, "wait"))!.deadlineAt!.getTime()).toBe(at.getTime() - DAY);
      expect(await stepOf(runId)).toBeUndefined();

      await db.update(workflowNodeExecutions).set({ deadlineAt: new Date(Date.now() - 1_000) }).where(eq(workflowNodeExecutions.runId, runId));
      await wake(runId);
      await go(runId);
      expect(await runOf(runId)).toMatchObject({ logicalStatus: "succeeded" });
    });

    it("continues at once past a date that is gone", async () => {
      const runId = await start(delay(from, -DAY), new Date(Date.now() + 60_000).toISOString());
      expect(await runOf(runId)).toMatchObject({ logicalStatus: "succeeded" });
      expect((await stepOf(runId, "wait"))!.output).toMatchObject({ alreadyPast: true });
    });

    it.each([
      [new Date(Date.now() + 200 * 86_400_000).toISOString(), "WAIT_DATE_TOO_FAR"],
      ["soon", "WAIT_DATE_INVALID"],
      [undefined, "MISSING_BINDING_VALUE"],
    ])("ends the run for the date %s", async (at, code) => {
      const runId = await start(delay(from), at);
      expect(await runOf(runId)).toMatchObject({ logicalStatus: "failed", error: code });
      expect(await stepOf(runId)).toBeUndefined();
    });
  });
});
