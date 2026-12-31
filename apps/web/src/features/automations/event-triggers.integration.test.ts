import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, isNull, lte, sql } from "drizzle-orm";

import {
  candidateNotes,
  candidateTags,
  candidates,
  db,
  domainEventOutbox,
  emailOutbox,
  interviews,
  member,
  user,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowRuns,
} from "@harly/db";

import { createAuthorizationFixture } from "@/test-support/authorization-fixture";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

const session = vi.hoisted(() => ({ workspaceId: "", userId: "" }));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/features/workspaces/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/workspaces/context")>()),
  getWorkspaceContext: async () => ({
    organization: { id: session.workspaceId },
    user: { id: session.userId, name: "Fixture", email: "fixture@example.test", image: null },
    roleKey: "owner",
  }),
}));

import { assignApplicationOwners } from "@/features/applications/ownership";
import { transitionApplications } from "@/features/applications/transitions";
import { addCandidateTag, createCandidateNote, removeCandidateTag } from "@/features/candidates/actions";
import {
  createCandidateNoteForApi,
  createCandidateTagForApi,
  deleteCandidateTagForApi,
} from "@/features/candidates/collaboration-service";
import { mergeCandidates } from "@/features/candidates/merge";
import { createReferralRecord } from "@/features/candidates/referrals/service";
import { closeInterview } from "@/features/interviews/lifecycle";
import { changeJobStatus } from "@/features/jobs/lifecycle";
import { createOfferForApi } from "@/features/offers/service";
import { createTask } from "@/features/tasks/actions";
import { createTaskForApi, updateTaskForApi } from "@/features/tasks/service";

import { semanticGraphHash } from "./definition/hash";
import type { WorkflowGraphV2 } from "./definition/schema-v2";
import { dispatchWorkflowEvent, dispatchWorkflowEventsFromOutbox } from "./dispatch";
import { runWorkflowV2 } from "./runtime/worker";
import type { Action, WorkflowEvent } from "./schema";

const tagAction = (label: string): Action => ({ type: "add_tag", config: { label }, continueOnError: false });
const noteAction: Action = { type: "add_note", config: { body: "Automated" }, continueOnError: false };

function graphOf(event: WorkflowEvent, filter: Record<string, string> | undefined, actions: Action[]): WorkflowGraphV2 {
  const ids = actions.map((_, index) => `action_${index}`);
  return {
    schemaVersion: 2,
    entryNodeId: "trigger",
    nodes: [
      { id: "trigger", type: "trigger", event, filter },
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
      { id: "e_t", source: "trigger", port: "next", target: ids[0] ?? "done" },
      ...ids.map((id, index) => ({ id: `e_${id}`, source: id, port: "success", target: ids[index + 1] ?? "done" })),
    ],
  };
}

describe.skipIf(!runPipelineIntegration)("event triggers (database)", () => {
  const fixtures: Array<{ cleanup: () => Promise<void> }> = [];

  async function workspace(): Promise<PipelineFixture> {
    const fx = await createPipelineFixture();
    fixtures.push(fx);
    await db.insert(member).values({
      id: `member-${fx.userId}`,
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "owner",
      createdAt: new Date(),
    });
    session.workspaceId = fx.workspaceId;
    session.userId = fx.userId;
    return fx;
  }

  async function colleague(fx: PipelineFixture) {
    const id = `colleague-${randomUUID()}`;
    await db.insert(user).values({ id, name: "Colleague", email: `${id}@example.test`, createdAt: new Date(), updatedAt: new Date() });
    await db.insert(member).values({ id: `member-${id}`, organizationId: fx.workspaceId, userId: id, role: "owner", createdAt: new Date() });
    return id;
  }

  async function publish(
    fx: { workspaceId: string; userId: string },
    event: WorkflowEvent,
    actions: Action[] = [],
    options: { filter?: Record<string, string>; graph?: unknown; createdById?: string; maxRunsPerMinute?: number } = {},
  ) {
    const recipe = { trigger: { event, filter: options.filter }, conditions: [], actions };
    const graph = (options.graph ?? graphOf(event, options.filter, actions)) as WorkflowGraphV2;
    const createdById = options.createdById ?? fx.userId;
    const [workflow] = await db
      .insert(workflowDefinitions)
      .values({
        workspaceId: fx.workspaceId,
        name: `On ${event}`,
        triggerEvent: event,
        createdById,
        engineVersion: 2,
        maxRunsPerMinute: options.maxRunsPerMinute ?? 1000,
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
        contentHash: options.graph ? randomUUID() : semanticGraphHash(graph),
        publishedAt: sql`now()`,
        createdById,
        triggerEvent: event,
        ...recipe,
      })
      .returning();
    await db.update(workflowDefinitions).set({ publishedVersionId: version!.id }).where(eq(workflowDefinitions.id, workflow!.id));
    return workflow!.id;
  }

  const runsOf = (workflowId: string) => db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, workflowId));

  const eventsOf = (fx: { workspaceId: string }, eventName: string) =>
    db
      .select()
      .from(domainEventOutbox)
      .where(and(eq(domainEventOutbox.workspaceId, fx.workspaceId), eq(domainEventOutbox.eventName, eventName)))
      // Marking a row as sent moves it: without an order they can come back swapped.
      .orderBy(domainEventOutbox.id);

  /** The scheduler's two jobs, until nothing is left to do. */
  async function settle(fx: { workspaceId: string }) {
    for (let round = 0; round < 60; round += 1) {
      await dispatchWorkflowEventsFromOutbox(500);
      const open = await db
        .select({ id: workflowRuns.id, logicalStatus: workflowRuns.logicalStatus })
        .from(workflowRuns)
        .where(
          and(
            eq(workflowRuns.workspaceId, fx.workspaceId),
            inArray(workflowRuns.logicalStatus, ["queued", "running"]),
            // A held or deferred run is not due yet.
            lte(workflowRuns.nextAttemptAt, sql`clock_timestamp()`),
          ),
        );
      for (const run of open) if (run.logicalStatus === "queued") await runWorkflowV2(run.id);
      const pending = await db
        .select({ id: domainEventOutbox.id })
        .from(domainEventOutbox)
        .where(and(eq(domainEventOutbox.workspaceId, fx.workspaceId), isNull(domainEventOutbox.automationsDispatchedAt)));
      const listening = await db
        .select({ event: workflowDefinitions.triggerEvent })
        .from(workflowDefinitions)
        .where(eq(workflowDefinitions.workspaceId, fx.workspaceId));
      const events = new Set(listening.map((row) => row.event));
      const waiting = pending.length
        ? await db
            .select({ eventName: domainEventOutbox.eventName })
            .from(domainEventOutbox)
            .where(inArray(domainEventOutbox.id, pending.map((row) => row.id)))
        : [];
      if (open.length === 0 && !waiting.some((row) => events.has(row.eventName))) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("automations did not settle");
  }

  afterAll(async () => {
    for (const fx of fixtures) await fx.cleanup();
  });

  describe("owner, tag and note events", () => {
    let fx: PipelineFixture;
    let target: { applicationId: string; candidateId: string };

    beforeAll(async () => {
      fx = await workspace();
      target = await fx.addApplication({ stageId: fx.stages.screening!.id });
    });

    it("emits a tag once from the dashboard, API and automation paths, and nothing on a no-op", async () => {
      session.workspaceId = fx.workspaceId;
      session.userId = fx.userId;
      const ids = { candidateId: target.candidateId, workspaceId: fx.workspaceId };
      await addCandidateTag({ ...ids, label: "vip" });
      await addCandidateTag({ ...ids, label: "vip" });
      const api = { workspaceId: fx.workspaceId, candidateId: target.candidateId, actorId: fx.userId };
      expect((await createCandidateTagForApi({ ...api, label: "vip" })).created).toBe(false);
      const { tag } = await createCandidateTagForApi({ ...api, label: "remote" });
      expect(await eventsOf(fx, "candidate.tag_added")).toHaveLength(2);

      await deleteCandidateTagForApi({ ...api, tagId: tag.id });
      await expect(deleteCandidateTagForApi({ ...api, tagId: tag.id })).rejects.toThrow();
      const [vip] = await db.select().from(candidateTags).where(eq(candidateTags.candidateId, target.candidateId));
      await removeCandidateTag({ ...ids, tagId: vip!.id });
      await removeCandidateTag({ ...ids, tagId: vip!.id });
      const removed = await eventsOf(fx, "candidate.tag_removed");
      expect(removed.map((event) => event.payload)).toEqual(
        expect.arrayContaining([
          { candidate: { id: target.candidateId }, tagId: tag.id },
          { candidate: { id: target.candidateId }, tagId: vip!.id },
        ]),
      );
      expect(removed).toHaveLength(2);

      // An automation adding and removing the same tag, twice each.
      const added = await publish(fx, "application.created", [
        tagAction("auto"),
        tagAction("auto"),
        { type: "remove_tag", config: { label: "auto" }, continueOnError: false },
        { type: "remove_tag", config: { label: "auto" }, continueOnError: false },
      ]);
      await dispatchWorkflowEvent(fx.workspaceId, "application.created", {
        application: { id: target.applicationId, candidateId: target.candidateId, jobId: fx.jobId },
      }, { sourceEventId: randomUUID() });
      await settle(fx);
      const [run] = await runsOf(added);
      expect(run!.logicalStatus).toBe("succeeded");
      expect(await eventsOf(fx, "candidate.tag_added")).toHaveLength(3);
      expect(await eventsOf(fx, "candidate.tag_removed")).toHaveLength(3);
      expect((await eventsOf(fx, "candidate.tag_added")).filter((e) => e.automationParentRunId === run!.id)).toHaveLength(1);
    }, 60_000);

    it("emits a note with ids and never its text", async () => {
      session.workspaceId = fx.workspaceId;
      session.userId = fx.userId;
      const teammate = await colleague(fx);
      await createCandidateNote({
        candidateId: target.candidateId,
        workspaceId: fx.workspaceId,
        body: "Confidential wording 9271",
        mentions: [{ userId: teammate, name: "Colleague" }],
      });
      await createCandidateNoteForApi({
        workspaceId: fx.workspaceId,
        candidateId: target.candidateId,
        actorId: fx.userId,
        body: "Confidential wording 9272",
      });
      const events = await eventsOf(fx, "candidate.note_added");
      expect(events).toHaveLength(2);
      expect(JSON.stringify(events.map((event) => event.payload))).not.toContain("Confidential");
      expect(events.map((event) => (event.payload as { mentionedUserIds: string[] }).mentionedUserIds)).toEqual(
        expect.arrayContaining([[teammate], []]),
      );
    });

    it("records each owner change once, also when two people assign at once", async () => {
      const owner = await colleague(fx);
      const input = { workspaceId: fx.workspaceId, actorUserId: fx.userId, applicationIds: [target.applicationId] };
      const results = await Promise.all([
        assignApplicationOwners({ ...input, ownerId: owner }),
        assignApplicationOwners({ ...input, ownerId: owner }),
      ]);
      expect(results.flatMap((result) => result.changed)).toHaveLength(1);
      expect(await assignApplicationOwners({ ...input, ownerId: owner })).toMatchObject({ changed: [] });
      await assignApplicationOwners({ ...input, ownerId: null });
      expect((await eventsOf(fx, "application.owner_changed")).map((event) => event.payload)).toEqual([
        { application: { id: target.applicationId }, fromOwnerId: null, toOwnerId: owner },
        { application: { id: target.applicationId }, fromOwnerId: owner, toOwnerId: null },
      ]);
    });

    it("tells automations about tags a merge gives the survivor, not about duplicates", async () => {
      const survivor = await fx.addApplication({ stageId: fx.stages.screening!.id });
      const duplicate = await fx.addJob().then(({ jobId, stages }) => fx.addApplication({ jobId, stageId: stages.screening!.id }));
      await db.insert(candidateTags).values([
        { workspaceId: fx.workspaceId, candidateId: survivor.candidateId, label: "both" },
        { workspaceId: fx.workspaceId, candidateId: duplicate.candidateId, label: "Both" },
        { workspaceId: fx.workspaceId, candidateId: duplicate.candidateId, label: "only-duplicate" },
      ]);
      const before = (await eventsOf(fx, "candidate.tag_added")).length;
      await mergeCandidates({
        workspaceId: fx.workspaceId,
        actorUserId: fx.userId,
        survivorId: survivor.candidateId,
        duplicateId: duplicate.candidateId,
      });
      const added = (await eventsOf(fx, "candidate.tag_added")).slice(before);
      expect(added.map((event) => (event.payload as { candidate: { id: string } }).candidate.id)).toEqual([survivor.candidateId]);
    });
  });

  describe("filters", () => {
    it("filters a tag by its label, and an owner change by job", async () => {
      const fx = await workspace();
      const target = await fx.addApplication({ stageId: fx.stages.screening!.id });
      const other = await fx.addJob();
      const vip = await publish(fx, "candidate.tag_added", [noteAction], { filter: { tagLabel: "VIP" } });
      const thisJob = await publish(fx, "application.owner_changed", [tagAction("owned")], { filter: { jobId: fx.jobId } });
      const otherJob = await publish(fx, "application.owner_changed", [], { filter: { jobId: other.jobId } });
      const api = { workspaceId: fx.workspaceId, candidateId: target.candidateId, actorId: fx.userId };
      await createCandidateTagForApi({ ...api, label: "junior" });
      await createCandidateTagForApi({ ...api, label: "vip" });
      await assignApplicationOwners({
        workspaceId: fx.workspaceId,
        actorUserId: fx.userId,
        applicationIds: [target.applicationId],
        ownerId: fx.userId,
      });
      await settle(fx);
      expect(await runsOf(vip)).toHaveLength(1);
      expect(await runsOf(otherJob)).toHaveLength(0);
      const [run] = await runsOf(thisJob);
      expect(run).toMatchObject({
        logicalStatus: "succeeded",
        triggerPayload: { candidateId: target.candidateId, jobId: fx.jobId },
      });
    }, 60_000);
  });

  describe("loops", () => {
    async function start() {
      const fx = await workspace();
      const target = await fx.addApplication({ stageId: fx.stages.screening!.id });
      const api = { workspaceId: fx.workspaceId, candidateId: target.candidateId, actorId: fx.userId };
      return { fx, target, api };
    }
    const tagsOf = async (candidateId: string) =>
      (await db.select().from(candidateTags).where(eq(candidateTags.candidateId, candidateId))).map((tag) => tag.label).sort();
    const notesOf = async (candidateId: string) =>
      db.select().from(candidateNotes).where(eq(candidateNotes.candidateId, candidateId));

    it("does not start a workflow from the tag it added itself", async () => {
      const { fx, target, api } = await start();
      const loop = await publish(fx, "candidate.tag_added", [tagAction("follow-up")]);
      await createCandidateTagForApi({ ...api, label: "first" });
      await settle(fx);
      expect(await runsOf(loop)).toHaveLength(1);
      expect(await tagsOf(target.candidateId)).toEqual(["first", "follow-up"]);
      // The automation's own event was delivered and discarded.
      expect(await eventsOf(fx, "candidate.tag_added")).toHaveLength(2);
    }, 60_000);

    it("does not start a workflow from the note it wrote itself", async () => {
      const { fx, target, api } = await start();
      const loop = await publish(fx, "candidate.note_added", [noteAction]);
      await createCandidateNoteForApi({ ...api, body: "Hello" });
      await settle(fx);
      expect(await runsOf(loop)).toHaveLength(1);
      expect(await notesOf(target.candidateId)).toHaveLength(2);
    });

    it("does not start a workflow from the owner it assigned itself", async () => {
      const { fx, target } = await start();
      const next = await colleague(fx);
      const input = { workspaceId: fx.workspaceId, actorUserId: fx.userId, applicationIds: [target.applicationId] };
      const loop = await publish(fx, "application.owner_changed");
      await assignApplicationOwners({ ...input, ownerId: fx.userId });
      await settle(fx);
      const [run] = await runsOf(loop);
      // What an assigning step will do: the change carries the run it came from.
      await assignApplicationOwners({ ...input, ownerId: next, automationParentRunId: run!.id });
      await settle(fx);
      expect(await runsOf(loop)).toHaveLength(1);
    });

    it("stops two workflows that feed each other", async () => {
      const { fx, target, api } = await start();
      const onTag = await publish(fx, "candidate.tag_added", [noteAction]);
      const onNote = await publish(fx, "candidate.note_added", [tagAction("noted")]);
      await createCandidateTagForApi({ ...api, label: "first" });
      await settle(fx);
      expect(await runsOf(onTag)).toHaveLength(1);
      expect(await runsOf(onNote)).toHaveLength(1);
      expect(await tagsOf(target.candidateId)).toEqual(["first", "noted"]);
      expect(await notesOf(target.candidateId)).toHaveLength(1);
    });

    it("runs once for each of 100 assignments made in bulk", async () => {
      const fx = await workspace();
      const ids: string[] = [];
      for (let index = 0; index < 100; index += 1) {
        ids.push((await fx.addApplication({ stageId: fx.stages.screening!.id })).applicationId);
      }
      const owned = await publish(fx, "application.owner_changed", [tagAction("owned")]);
      await assignApplicationOwners({ workspaceId: fx.workspaceId, actorUserId: fx.userId, applicationIds: ids, ownerId: fx.userId });
      expect(await eventsOf(fx, "application.owner_changed")).toHaveLength(100);
      await settle(fx);
      const runs = await runsOf(owned);
      expect(runs).toHaveLength(100);
      expect(new Set(runs.map((run) => (run.triggerPayload as { application: { id: string } }).application.id)).size).toBe(100);
      expect(runs.every((run) => run.logicalStatus === "succeeded")).toBe(true);
    }, 240_000);
  });

  describe("events the product already emitted", () => {
    it("starts a run with the records of each, once", async () => {
      const fx = await workspace();
      const target = await fx.addApplication({ stageId: fx.stages.offer!.id });
      const events = [
        "offer.created",
        "task.created",
        "task.updated",
        "interview.no_show",
        "candidate.referred",
        "job.updated",
        "job.closed",
      ] as const;
      const workflows = new Map<WorkflowEvent, string>();
      for (const event of events) {
        const actions = event.startsWith("job.") ? [] : [tagAction(`seen-${event}`)];
        workflows.set(event, await publish(fx, event, actions, { filter: { jobId: fx.jobId } }));
      }

      await createOfferForApi({
        workspaceId: fx.workspaceId,
        actorUserId: fx.userId,
        applicationId: target.applicationId,
        values: { title: "Engineer", documentIds: [] } as never,
      });
      const task = await createTaskForApi({
        workspaceId: fx.workspaceId,
        actorId: fx.userId,
        values: { title: "Call", ownerId: fx.userId, candidateId: target.candidateId, jobId: fx.jobId },
      });
      await updateTaskForApi({ workspaceId: fx.workspaceId, actorId: fx.userId, taskId: task.id, values: { title: "Call back" } });
      const [interview] = await db
        .insert(interviews)
        .values({
          workspaceId: fx.workspaceId,
          applicationId: target.applicationId,
          candidateId: target.candidateId,
          jobId: fx.jobId,
          scheduledAt: new Date(Date.now() - 3_600_000),
          type: "screening",
        })
        .returning();
      const ctx = { workspaceId: fx.workspaceId, actorUserId: fx.userId, via: "test" } as never;
      await closeInterview(ctx, interview!.id, "no_show");
      await closeInterview(ctx, interview!.id, "no_show");
      await db.transaction((tx) =>
        createReferralRecord(tx, {
          workspaceId: fx.workspaceId,
          candidateId: target.candidateId,
          jobId: fx.jobId,
          referredById: fx.userId,
          createdById: fx.userId,
        } as never),
      );
      const actor = { userId: fx.userId };
      await changeJobStatus({ workspaceId: fx.workspaceId, jobId: fx.jobId, status: "draft", actor, source: "dashboard" } as never);
      await changeJobStatus({ workspaceId: fx.workspaceId, jobId: fx.jobId, status: "closed", actor, source: "dashboard" } as never);
      await settle(fx);

      for (const event of events) {
        const runs = await runsOf(workflows.get(event)!);
        expect([event, runs.map((run) => [run.logicalStatus, run.error])]).toEqual([event, [["succeeded", null]]]);
      }
    });
  });

  describe("a task created in the dashboard", () => {
    it("carries its links, so the job filter and candidate steps work", async () => {
      const fx = await workspace();
      const target = await fx.addApplication({ stageId: fx.stages.screening!.id });
      const workflow = await publish(fx, "task.created", [tagAction("has-task")], { filter: { jobId: fx.jobId } });
      expect(
        await createTask({
          title: "Call",
          ownerId: fx.userId,
          priority: "medium",
          status: "pending",
          candidateId: target.candidateId,
          jobId: fx.jobId,
        } as never),
      ).toMatchObject({ success: true });
      await settle(fx);
      expect((await runsOf(workflow)).map((run) => run.logicalStatus)).toEqual(["succeeded"]);
    });
  });

  describe("delayed rejection", () => {
    it("holds candidate-visible steps of the new triggers", async () => {
      const fx = await workspace();
      const target = await fx.addApplication({ stageId: fx.stages.offer!.id });
      await db.update(candidates).set({ email: `held-${randomUUID()}@example.test` }).where(eq(candidates.id, target.candidateId));
      await createOfferForApi({
        workspaceId: fx.workspaceId,
        actorUserId: fx.userId,
        applicationId: target.applicationId,
        values: { title: "Engineer", documentIds: [] } as never,
      });
      const email: Action = { type: "send_email", config: { subject: "Hello", body: "A note" }, continueOnError: false };
      const onWithdrawn = await publish(fx, "offer.withdrawn", [email]);
      const onTag = await publish(fx, "candidate.tag_added", [email]);
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor: allowAllActor(fx.userId),
        applicationIds: [target.applicationId],
        transition: {
          kind: "reject",
          rejection: { reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours: 24 },
        },
      });
      await createCandidateTagForApi({ workspaceId: fx.workspaceId, candidateId: target.candidateId, actorId: fx.userId, label: "x" });
      await settle(fx);
      for (const workflowId of [onWithdrawn, onTag]) {
        const [run] = await runsOf(workflowId);
        expect(run).toMatchObject({ logicalStatus: "queued", error: "WAITING_FOR_REJECTION_NOTICE" });
      }
      const sent = await db
        .select()
        .from(emailOutbox)
        .where(and(eq(emailOutbox.workspaceId, fx.workspaceId), sql`${emailOutbox.kind} like 'workflow%'`));
      expect(sent).toHaveLength(0);
    });
  });

  describe("a definition this release cannot read", () => {
    it("records it on that workflow, runs the others and does not retry", async () => {
      const fx = await workspace();
      const target = await fx.addApplication({ stageId: fx.stages.screening!.id });
      const newer = await publish(fx, "candidate.tag_added", [], {
        graph: {
          schemaVersion: 2,
          entryNodeId: "trigger",
          nodes: [{ id: "trigger", type: "trigger", event: "candidate.tag_added" }, { id: "n", type: "from_the_future" }],
          edges: [],
        },
      });
      const healthy = await publish(fx, "candidate.tag_added", [noteAction]);
      const pointerless = await publish(fx, "candidate.tag_added");
      await db.update(workflowDefinitions).set({ publishedVersionId: null }).where(eq(workflowDefinitions.id, pointerless));

      await createCandidateTagForApi({ workspaceId: fx.workspaceId, candidateId: target.candidateId, actorId: fx.userId, label: "x" });
      await settle(fx);

      for (const workflowId of [newer, pointerless]) {
        expect((await runsOf(workflowId)).map((run) => [run.status, run.error])).toEqual([["failed", "WORKFLOW_DEFINITION_UNREADABLE"]]);
      }
      expect((await runsOf(healthy)).map((run) => run.logicalStatus)).toEqual(["succeeded"]);
      const [event] = await eventsOf(fx, "candidate.tag_added");
      expect(event!.automationsDispatchedAt).not.toBeNull();
      // A second delivery adds nothing.
      await dispatchWorkflowEvent(fx.workspaceId, "candidate.tag_added", event!.payload as Record<string, unknown>, {
        sourceEventId: event!.eventId,
      });
      expect(await runsOf(newer)).toHaveLength(1);
    });
  });

  describe("authorization", () => {
    it("acts only where the creator may, whatever started the run", async () => {
      const fx = await createAuthorizationFixture();
      fixtures.push(fx);
      // May edit candidates, but only on the assigned jobs.
      await db.execute(sql`
        update custom_roles set permissions = permissions || '["candidates:edit"]'::jsonb
        where workspace_id = ${fx.workspaceId} and key = ${fx.roleKeys.scoped}
      `);
      await db.insert(member).values({
        id: `member-${fx.users.scoped}`,
        organizationId: fx.workspaceId,
        userId: fx.users.scoped,
        role: fx.roleKeys.scoped,
        createdAt: new Date(),
      });
      const scoped = { workspaceId: fx.workspaceId, userId: fx.users.scoped };
      const workflow = await publish(scoped, "candidate.tag_added", [tagAction("touched")]);
      for (const candidateId of [fx.candidateA, fx.candidateB]) {
        await createCandidateTagForApi({ workspaceId: fx.workspaceId, candidateId, actorId: fx.users.scoped, label: "new" });
      }
      await settle(fx);
      const outcome = new Map(
        (await runsOf(workflow)).map((run) => [(run.triggerPayload as { candidate: { id: string } }).candidate.id, run.logicalStatus]),
      );
      expect(outcome.get(fx.candidateA)).toBe("succeeded");
      expect(outcome.get(fx.candidateB)).toBe("failed");
      const touched = await db.select().from(candidateTags).where(and(eq(candidateTags.workspaceId, fx.workspaceId), eq(candidateTags.label, "touched")));
      expect(touched.map((tag) => tag.candidateId)).toEqual([fx.candidateA]);
    });

    it("never starts another workspace's workflows", async () => {
      const own = await workspace();
      const other = await workspace();
      const target = await own.addApplication({ stageId: own.stages.screening!.id });
      const foreign = await publish(other, "candidate.tag_added");
      await createCandidateTagForApi({ workspaceId: own.workspaceId, candidateId: target.candidateId, actorId: own.userId, label: "x" });
      await settle(own);
      expect(await runsOf(foreign)).toHaveLength(0);
    });
  });

  describe("dispatch cost", () => {
    it("reads each workflow a bounded number of times", async () => {
      const fx = await workspace();
      const target = await fx.addApplication({ stageId: fx.stages.screening!.id });
      for (let index = 0; index < 200; index += 1) await publish(fx, "candidate.tag_added");
      // Deferred admission: the runs are created but none starts, so only dispatch is counted.
      await db
        .update(workflowDefinitions)
        .set({ circuitOpenUntil: new Date(Date.now() + 3_600_000) })
        .where(eq(workflowDefinitions.workspaceId, fx.workspaceId));
      const counts: Record<string, number> = {};
      const counted = new Proxy(db, {
        get(real, property) {
          const value = Reflect.get(real, property) as unknown;
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            counts[String(property)] = (counts[String(property)] ?? 0) + 1;
            return (value as (...a: unknown[]) => unknown).apply(real, args);
          };
        },
      });
      const [tag] = await db
        .insert(candidateTags)
        .values({ workspaceId: fx.workspaceId, candidateId: target.candidateId, label: "perf" })
        .returning();
      const started = performance.now();
      await dispatchWorkflowEvent(
        fx.workspaceId,
        "candidate.tag_added",
        { candidate: { id: target.candidateId }, tagId: tag!.id },
        { sourceEventId: randomUUID(), database: counted },
      );
      console.info("dispatch of 1 event over 200 workflows", counts, `${Math.round(performance.now() - started)}ms`);
      expect(
        (await db.select().from(workflowRuns).where(eq(workflowRuns.workspaceId, fx.workspaceId))).length,
      ).toBe(200);
      // Per workflow: the loop guard, the published version and the transaction that
      // inserts and admits the run. Once per event: the outbox position, event waits, the workflow list and the tag name.
      expect(counts).toEqual({ select: 405, transaction: 200 });
    }, 120_000);
  });
});
