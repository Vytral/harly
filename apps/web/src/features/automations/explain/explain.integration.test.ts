/** Who may learn what from a test and from "Why didn't it run?", and each answer. */
import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  activityEvents,
  aiEvaluations,
  applications,
  auditLogs,
  candidates,
  db,
  domainEventOutbox,
  emailOutbox,
  interviewFeedbackRequests,
  workflowDefinitions,
  workflowRuns,
  workflowTriggerLog,
  workspaceAutomationPolicies,
  workspaceSettings,
} from "@harly/db";

import { createAuthorizationFixture, type AuthorizationFixture } from "@/test-support/authorization-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

import { setWorkspaceAutomationEnabled } from "../data";
import { dispatchWorkflowEvent } from "../dispatch";
import { workspaceDay } from "../trigger-log";
import { testWorkflow, TestRefused } from "./dry-run";
import { listPastEvents } from "./events";
import { actionStep, actorOf, addOwner, linearGraph, publishedWorkflow, storedEvent } from "./testing.fixtures";
import { explainNotRun, listWhyNotApplications } from "./why-not";

const DAY = 86_400_000;

/**
 * The values of an answer that show a number. Names, ids and times are left out:
 * made at random, they contain any short number sooner or later.
 */
function valuesShowing(answer: unknown, number: string): string[] {
  const found: string[] = [];
  JSON.stringify(answer, (key, value) => {
    if (key === "at" || key === "subject") return undefined;
    if ((typeof value === "string" || typeof value === "number") && new RegExp(`(^|\\W)${number}(\\W|$)`).test(String(value))) {
      found.push(String(value));
    }
    return value;
  });
  return found;
}

describe.skipIf(!runPipelineIntegration)("explaining automations (database)", () => {
  let fx: AuthorizationFixture;
  let owner: string;
  let appA: string;
  let appB: string;
  let eventA: string;
  let eventB: string;
  let workflowId: string;

  const applicationOf = async (candidateId: string) =>
    (await db.select({ id: applications.id }).from(applications).where(eq(applications.candidateId, candidateId)))[0]!.id;
  const payload = (applicationId: string, candidateId: string, jobId: string) => ({
    application: { id: applicationId, candidateId, jobId },
    candidateId,
    jobId,
  });
  const boss = () => actorOf(fx.workspaceId, owner);
  /** Manages automations, sees only job A. */
  const scoped = () =>
    actorOf(fx.workspaceId, fx.users.scoped, ["automations:manage", "candidates:view"], { jobAccess: "assigned", departments: [], regions: [] });
  /** Manages automations, sees no candidate. */
  const blind = () => actorOf(fx.workspaceId, owner, ["automations:manage"]);
  const tagGraph = () => linearGraph("application.created", [actionStep("add_tag", { label: "seen" })]);
  const run = (actor: ReturnType<typeof boss>, subject: Parameters<typeof testWorkflow>[1]["subject"], graph = tagGraph()) =>
    testWorkflow(actor, { workflowId, definition: { kind: "draft", graph }, subject });

  beforeAll(async () => {
    fx = await createAuthorizationFixture();
    owner = await addOwner(fx.workspaceId);
    appA = await applicationOf(fx.candidateA);
    appB = await applicationOf(fx.candidateB);
    workflowId = await publishedWorkflow(fx.workspaceId, owner, tagGraph(), { publishedAt: new Date(Date.now() - 20 * DAY) });
    eventA = String((await storedEvent(fx.workspaceId, "application.created", payload(appA, fx.candidateA, fx.jobA))).id);
    eventB = String((await storedEvent(fx.workspaceId, "application.created", payload(appB, fx.candidateB, fx.jobB))).id);
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  it("needs the automations permission", async () => {
    const actor = actorOf(fx.workspaceId, owner, ["candidates:view"]);
    await expect(run(actor, { kind: "sample" })).rejects.toThrow(/permission/i);
    await expect(listPastEvents(actor, { event: "application.created" })).rejects.toThrow(/permission/i);
    await expect(explainNotRun(actor, { workflowId, candidateId: fx.candidateA })).rejects.toThrow(/permission/i);
    await expect(listWhyNotApplications(actor, fx.candidateA)).rejects.toThrow(/permission/i);
  });

  it("shows nothing about a candidate outside the job scope", async () => {
    const page = await listPastEvents(scoped(), { event: "application.created" });
    expect(page.items.map((item) => item.id)).toEqual([eventA]);
    expect(JSON.stringify(page)).not.toContain("Zed");

    const refused = await run(scoped(), { kind: "event", id: eventB }).catch((error: TestRefused) => error.code);
    const unknown = await run(scoped(), { kind: "event", id: "999999999" }).catch((error: TestRefused) => error.code);
    expect(refused).toBe("eventUnavailable");
    expect(unknown).toBe(refused);
    await expect(run(scoped(), { kind: "candidate", candidateId: fx.candidateB })).rejects.toMatchObject({ code: "candidateUnavailable" });
    await expect(explainNotRun(scoped(), { workflowId, candidateId: fx.candidateB })).rejects.toMatchObject({ code: "candidateUnavailable" });
    expect(await listWhyNotApplications(scoped(), fx.candidateB)).toEqual([]);
    // A candidate with one application in scope and one outside it.
    expect((await listWhyNotApplications(scoped(), fx.candidateAB)).map((row) => row.id)).toEqual([fx.applicationAB.onA]);
    await expect(
      explainNotRun(scoped(), { workflowId, candidateId: fx.candidateAB, applicationId: fx.applicationAB.onB }),
    ).rejects.toMatchObject({ code: "candidateUnavailable" });
  });

  it("reads well for a candidate who has not applied anywhere", async () => {
    const [candidate] = await db
      .insert(candidates)
      .values({ workspaceId: fx.workspaceId, firstName: "No", lastName: "Application", email: `${randomUUID()}@example.test` })
      .returning({ id: candidates.id });
    const graph = linearGraph("application.hired", [actionStep("add_note", { body: "Hired for {{job_title}}." })]);
    const result = await run(boss(), { kind: "candidate", candidateId: candidate!.id }, graph);
    expect(JSON.stringify(result)).toContain("Hired for (no job).");
  });

  it("says nothing about a step that names a candidate outside the scope", async () => {
    const graph = linearGraph("application.created", [actionStep("send_email", { subject: "Hi {{candidate_first_name}}", body: "x", candidateId: fx.candidateB })]);
    const result = await run(scoped(), { kind: "event", id: eventA }, graph);
    const step = result.steps.find((entry) => entry.nodeId === "step")!;
    expect(step.action?.reasons).toEqual([{ code: "outside_your_access" }]);
    expect(JSON.stringify(result)).not.toContain("Zed");
  });

  it("lets someone without candidate access test with sample data only", async () => {
    expect(await listPastEvents(blind(), { event: "application.created" })).toEqual({ items: [], nextCursor: null });
    await expect(run(blind(), { kind: "candidate" })).rejects.toMatchObject({ code: "noCandidateAccess" });
    await expect(run(blind(), { kind: "event", id: eventA })).rejects.toMatchObject({ code: "noCandidateAccess" });
    await expect(explainNotRun(blind(), { workflowId, candidateId: fx.candidateA })).rejects.toMatchObject({ code: "noCandidateAccess" });
    const result = await run(blind(), { kind: "sample" });
    expect(result.terminal).toBe("succeeded");
    expect(JSON.stringify(result)).not.toContain("Alpha");
  });

  it("keeps workspaces apart", async () => {
    const other = actorOf(fx.otherWorkspaceCandidate.workspaceId, owner);
    await expect(run(other, { kind: "sample" })).rejects.toMatchObject({ code: "workflowNotFound" });
    await expect(explainNotRun(other, { workflowId, candidateId: fx.otherWorkspaceCandidate.candidateId })).rejects.toMatchObject({ code: "workflowNotFound" });
    expect((await listPastEvents(other, { event: "application.created" })).items).toEqual([]);
    await expect(run(boss(), { kind: "candidate", candidateId: fx.otherWorkspaceCandidate.candidateId })).rejects.toMatchObject({ code: "candidateUnavailable" });
    await expect(explainNotRun(boss(), { workflowId, candidateId: fx.otherWorkspaceCandidate.candidateId })).rejects.toMatchObject({ code: "candidateUnavailable" });
  });

  it("pages past events and leaves out erased people", async () => {
    const event = "candidate.created";
    for (let index = 0; index < 12; index += 1) {
      await storedEvent(fx.workspaceId, event, { candidateId: fx.candidateA });
    }
    const first = await listPastEvents(boss(), { event });
    expect(first.items).toHaveLength(10);
    const second = await listPastEvents(boss(), { event, cursor: first.nextCursor });
    expect(second.items).toHaveLength(2);
    expect(second.nextCursor).toBeNull();
    await db.update(candidates).set({ anonymizedAt: new Date() }).where(eq(candidates.id, fx.candidateA));
    expect((await listPastEvents(boss(), { event })).items).toEqual([]);
    await db.update(candidates).set({ anonymizedAt: null }).where(eq(candidates.id, fx.candidateA));
  });

  it("lists past runs of a time trigger, a page at a time, without skipping one", async () => {
    const event = "application.stage_idle";
    const startedAt = new Date();
    await db.insert(workflowRuns).values(
      Array.from({ length: 11 }, () => ({ workspaceId: fx.workspaceId, workflowId, triggerEvent: event, applicationId: appA, candidateId: fx.candidateA, triggerPayload: payload(appA, fx.candidateA, fx.jobA), status: "succeeded" as const, startedAt })),
    );
    const first = await listPastEvents(boss(), { event });
    const second = await listPastEvents(boss(), { event, cursor: first.nextCursor });
    expect(new Set([...first.items, ...second.items].map((item) => item.id)).size).toBe(11);
    await db.delete(workflowRuns).where(and(eq(workflowRuns.workspaceId, fx.workspaceId), eq(workflowRuns.triggerEvent, event)));
  });

  it("tells the draft and the published version apart", async () => {
    const draft = await run(boss(), { kind: "sample" }, linearGraph("application.created", [actionStep("add_tag", { label: "other" })]));
    expect(draft.definition).toMatchObject({ source: "draft", matchesPublished: false, version: null });
    const published = await testWorkflow(boss(), { workflowId, definition: { kind: "published" }, subject: { kind: "sample" } });
    expect(published.definition).toMatchObject({ source: "published", matchesPublished: true, version: 1, engine: 2 });

    // A first-engine workflow has no version row: its recipe is what is live.
    const [legacy] = await db
      .insert(workflowDefinitions)
      .values({ workspaceId: fx.workspaceId, name: "Old", publishedAt: new Date(), createdById: owner, engineVersion: 1, triggerEvent: "application.created", trigger: { event: "application.created" }, actions: [{ type: "add_tag", config: { label: "old" } }] })
      .returning();
    const old = await testWorkflow(boss(), { workflowId: legacy!.id, definition: { kind: "published" }, subject: { kind: "sample" } });
    expect(old.definition.engine).toBe(1);
    expect(old.steps.find((step) => step.actionType === "add_tag")?.status).toBe("run");
  });

  it("tests the published version whatever the steps of the draft are called", async () => {
    const result = await testWorkflow(boss(), {
      workflowId,
      definition: { kind: "published" },
      subject: { kind: "sample" },
      fixtures: { only_in_the_draft: { status: "succeeded", output: {} } },
    });
    expect(result.terminal).toBe("succeeded");
    expect(result.steps.find((step) => step.nodeId === "step")?.status).toBe("run");
  });

  it("explains conditions clause by clause and tells a missing field from a no", async () => {
    const graph = linearGraph("application.created", [
      {
        id: "check",
        type: "condition",
        tree: [
          {
            type: "or",
            children: [
              { type: "leaf", field: { kind: "application", path: "status" }, op: "eq", value: "hired" },
              { type: "leaf", field: { kind: "candidate", path: "tags" }, op: "includes", value: "vip" },
              { type: "leaf", field: { kind: "candidate", path: "headline" }, op: "eq", value: "x" },
            ],
          },
        ],
      },
    ]);
    const result = await run(boss(), { kind: "candidate", candidateId: fx.candidateA }, graph);
    const step = result.steps.find((entry) => entry.nodeId === "check")!;
    expect(step.status).toBe("not_matched");
    expect(step.clauses).toMatchObject([
      {
        kind: "or",
        result: "no",
        children: [
          { field: "application.status", found: { state: "value", text: "active" }, expected: "hired", result: "no" },
          { field: "candidate.tags", found: { state: "missing_field" } },
          { field: "candidate.headline", found: { state: "empty" } },
        ],
      },
    ]);
  });

  it("keeps a score the viewer owes feedback on out of the answer", async () => {
    await db.insert(aiEvaluations).values({ workspaceId: fx.workspaceId, applicationId: appA, candidateId: fx.candidateA, jobId: fx.jobA, score: 87, provider: "test", modelId: "test", recommendation: "yes", summary: "s", source: "ai" } as typeof aiEvaluations.$inferInsert);
    await db.insert(interviewFeedbackRequests).values({ workspaceId: fx.workspaceId, applicationId: appA, userId: fx.users.scoped, requestedById: owner, dueAt: new Date() } as typeof interviewFeedbackRequests.$inferInsert);
    const graph = linearGraph("application.created", [
      { id: "check", type: "condition", tree: [{ type: "leaf", field: { kind: "ai", path: "score" }, op: "gte", value: 80 }] },
      actionStep("add_tag", { label: "strong" }),
    ]);
    const hidden = await run(scoped(), { kind: "event", id: eventA }, graph);
    expect(hidden.steps.find((entry) => entry.nodeId === "check")).toMatchObject({ status: "hidden", clauses: [{ result: "hidden", found: { state: "hidden" } }] });
    expect(hidden.steps.find((entry) => entry.nodeId === "step")?.status).toBe("not_reached");
    expect(valuesShowing(hidden, "87")).toEqual([]);
    const seen = await run(boss(), { kind: "event", id: eventA }, graph);
    expect(seen.steps.find((entry) => entry.nodeId === "check")).toMatchObject({ status: "matched", clauses: [{ found: { text: "87" } }] });
    expect(valuesShowing(seen, "87")).not.toEqual([]);
  });

  it("does not give offer terms to someone who does not manage offers", async () => {
    const graph = linearGraph("application.created", [actionStep("create_offer", { title: "Offer", salaryAmount: "91234" })]);
    expect(JSON.stringify(await run(boss(), { kind: "event", id: eventA }, graph))).toContain("91234");
    expect(JSON.stringify((await run(scoped(), { kind: "event", id: eventA }, graph)).steps)).not.toContain("91234");
  });

  it("waits for a held rejection and says until when", async () => {
    const notice = new Date(Date.now() + DAY);
    const emailEventId = randomUUID();
    await db.update(applications).set({ status: "rejected" }).where(eq(applications.id, appB));
    await db.insert(activityEvents).values({ workspaceId: fx.workspaceId, entityType: "application", entityId: appB, type: "application.rejected", metadata: { candidateNoticeAt: notice.toISOString(), emailEventId } });
    await db.insert(emailOutbox).values({ workspaceId: fx.workspaceId, kind: "pipeline.rejected", dedupeKey: `pipeline:${emailEventId}`, payload: { applicationId: appB } });
    const event = await storedEvent(fx.workspaceId, "application.rejected", payload(appB, fx.candidateB, fx.jobB));
    const graph = linearGraph("application.rejected", [actionStep("send_email", { subject: "Sorry", body: "x" })]);
    const result = await run(boss(), { kind: "event", id: String(event.id) }, graph);
    const step = result.steps.find((entry) => entry.nodeId === "step")!;
    expect(step.status).toBe("wait");
    expect(step.action?.reasons).toContainEqual({ code: "hold_waiting_for_rejection_notice", params: undefined });
    expect(new Date(step.action!.until!).getTime()).toBeGreaterThan(notice.getTime());
    await db.update(applications).set({ status: "active" }).where(eq(applications.id, appB));
  });

  it("follows the real branch when a step would fail", async () => {
    const graph = linearGraph("application.created", [
      actionStep("move_stage", { toStageName: "Nowhere" }),
      actionStep("add_tag", { label: "after" }, "after"),
    ]);
    const result = await run(boss(), { kind: "event", id: eventA }, graph);
    expect(result.terminal).toBe("failed");
    expect(result.steps.find((entry) => entry.nodeId === "step")?.status).toBe("fail");
    expect(result.steps.find((entry) => entry.nodeId === "after")?.status).toBe("not_reached");
  });

  describe("why didn't it run", () => {
    const answer = async (id: string, extra: { candidateId?: string; applicationId?: string; at?: string } = {}) => {
      const result = await explainNotRun(boss(), { workflowId: id, candidateId: fx.candidateA, applicationId: appA, ...extra });
      return { ...result, codes: result.checks.filter((check) => check.state !== "ok").map((check) => check.reason.code) };
    };
    const published = (options: Parameters<typeof publishedWorkflow>[3] = {}, filter?: Record<string, string>) =>
      publishedWorkflow(fx.workspaceId, owner, linearGraph("application.created", [actionStep("add_tag", { label: "seen" })], filter), {
        publishedAt: new Date(Date.now() - 20 * DAY),
        ...options,
      });

    it("never published, and published after the event", async () => {
      const [draft] = await db
        .insert(workflowDefinitions)
        .values({ workspaceId: fx.workspaceId, name: "Draft", status: "draft", enabled: false, engineVersion: 2, triggerEvent: "application.created", trigger: { event: "application.created" }, createdAt: new Date(Date.now() - 30 * DAY) })
        .returning();
      expect((await answer(draft!.id)).codes).toEqual(["never_published"]);
      const later = await published({ publishedAt: new Date(Date.now() + 1000), createdAt: new Date(Date.now() - 30 * DAY) });
      expect((await answer(later)).codes).toEqual(["event_before_publication"]);
      const young = await published({ publishedAt: new Date() });
      expect((await answer(young, { at: new Date(Date.now() - 40 * DAY).toISOString() })).codes).toEqual(["not_created_yet"]);
    });

    it("paused then, by the audit log, though on now", async () => {
      const id = await published();
      const log = (action: string, at: number, type = "workflow", resourceId = id) =>
        db.insert(auditLogs).values({ workspaceId: fx.workspaceId, action, resourceType: type, resourceId, createdAt: new Date(at) });
      await log("automation.paused", Date.now() - 2 * DAY);
      await log("automation.resumed", Date.now() + DAY);
      expect((await answer(id)).codes).toEqual(["workflow_paused_then"]);
      const other = await published();
      await log("automation.workspace_paused", Date.now() - 2 * DAY, "workspace_automation_policy", fx.workspaceId);
      expect((await answer(other)).codes).toEqual(["workspace_paused_then"]);
      await log("automation.workspace_resumed", Date.now() - DAY, "workspace_automation_policy", fx.workspaceId);
      await db.update(workflowDefinitions).set({ status: "paused", enabled: false }).where(eq(workflowDefinitions.id, other));
      expect((await answer(other)).codes).toContain("pause_unknown");
      await db.delete(workspaceAutomationPolicies).where(eq(workspaceAutomationPolicies.workspaceId, fx.workspaceId));
    });

    it("skipped by a workspace pause: known from the audit log, uncertain without it", async () => {
      const id = await published();
      const pause = (enabled: boolean) =>
        setWorkspaceAutomationEnabled({ workspaceId: fx.workspaceId, actorId: owner, enabled, reason: enabled ? "Back" : "Holiday" });

      await pause(false);
      await storedEvent(fx.workspaceId, "application.created", payload(appA, fx.candidateA, fx.jobA));
      // Still paused: the pause itself says since when.
      expect((await answer(id)).codes).toEqual(["workspace_paused_then"]);
      await pause(true);
      // Resumed and nothing audited: only that it started listening again is known.
      expect(await answer(id)).toMatchObject({ answer: "unknown", codes: ["listening_restarted"] });
      const late = await storedEvent(fx.workspaceId, "application.created", payload(appA, fx.candidateA, fx.jobA), {
        createdAt: new Date(Date.now() - 60_000),
        processed: false,
      });
      expect((await answer(id)).codes).toEqual(["event_before_listening"]);
      // The later cases read the newest event of the person.
      await db.delete(domainEventOutbox).where(eq(domainEventOutbox.id, late.id));
      await db.delete(workspaceAutomationPolicies).where(eq(workspaceAutomationPolicies.workspaceId, fx.workspaceId));
    });

    it("notes at dispatch what a pause and a later activation skip", async () => {
      const graph = (jobId?: string) =>
        linearGraph("application.withdrawn", [actionStep("add_tag", { label: "seen" })], jobId ? { jobId } : undefined);
      const publish = (jobId?: string) =>
        publishedWorkflow(fx.workspaceId, owner, graph(jobId), { publishedAt: new Date(Date.now() - 20 * DAY) });
      const listening = await publish();
      const elsewhere = await publish(fx.jobB);
      const rows = async (workflow: string) =>
        (await db.select().from(workflowTriggerLog).where(eq(workflowTriggerLog.workflowId, workflow))).map((row) => row.reason);
      const emit = async (options: { occurredAt?: Date } = {}) => {
        const data = payload(appA, fx.candidateA, fx.jobA);
        const event = await storedEvent(fx.workspaceId, "application.withdrawn", data, { createdAt: options.occurredAt });
        expect(
          await dispatchWorkflowEvent(fx.workspaceId, "application.withdrawn", data, {
            sourceEventId: event.eventId,
            occurredAt: event.createdAt,
          }),
        ).toBe(true);
      };

      await db.insert(workspaceAutomationPolicies).values({ workspaceId: fx.workspaceId, enabled: false, pausedAt: new Date(Date.now() - 60_000) });
      await emit();
      await emit();
      expect(await rows(listening)).toEqual(["workspace_paused"]);
      expect(await rows(elsewhere)).toEqual([]);
      await db.delete(workspaceAutomationPolicies).where(eq(workspaceAutomationPolicies.workspaceId, fx.workspaceId));
      // The pause is over and left nothing else behind: the note still says why.
      expect(await answer(listening)).toMatchObject({ answer: "blocked", codes: ["log_workspace_paused"] });

      const late = await publish();
      await db.update(workflowDefinitions).set({ timeActivatedAt: new Date() }).where(eq(workflowDefinitions.id, late));
      await emit({ occurredAt: new Date(Date.now() - 60_000) });
      expect(await rows(late)).toEqual(["before_activation"]);
      expect((await answer(late)).codes).toEqual(["log_before_activation"]);
      expect(await db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, late))).toEqual([]);
    });

    it("a run closed on resuming is not reported as having run", async () => {
      const id = await published();
      await db.insert(workflowRuns).values({ workspaceId: fx.workspaceId, workflowId: id, triggerEvent: "application.created", applicationId: appA, candidateId: fx.candidateA, status: "cancelled", logicalStatus: "cancelled", error: "WORKSPACE_PAUSED" });
      const result = await answer(id);
      expect(result).toMatchObject({ answer: "blocked", codes: ["run_closed_workspace_paused"] });
      expect(result.run).toBeDefined();
    });

    it("the event never happened, or can no longer be known", async () => {
      const graph = linearGraph("offer.accepted", [actionStep("add_tag", { label: "seen" })]);
      const id = await publishedWorkflow(fx.workspaceId, owner, graph, { publishedAt: new Date(Date.now() - 30 * DAY) });
      expect(await answer(id)).toMatchObject({ answer: "blocked", codes: ["event_never_happened"] });
      expect(await answer(id, { at: new Date(Date.now() - 20 * DAY).toISOString() })).toMatchObject({ answer: "unknown", codes: ["events_not_kept"] });
    });

    it("filtered out, with the values", async () => {
      const id = await published({}, { jobId: fx.jobB });
      const result = await answer(id);
      expect(result.codes).toEqual(["filter_mismatch"]);
      expect(result.checks.at(-1)?.reason.params).toMatchObject({ key: "jobId" });
    });

    it("not processed yet", async () => {
      const graph = linearGraph("application.withdrawn", [actionStep("add_tag", { label: "seen" })]);
      const id = await publishedWorkflow(fx.workspaceId, owner, graph);
      await storedEvent(fx.workspaceId, "application.withdrawn", payload(appA, fx.candidateA, fx.jobA), { processed: false });
      expect((await answer(id)).codes).toEqual(["event_not_processed"]);
    });

    it.each(["loop_guard", "depth_limit", "reentry", "deferred_quota", "action_held", "filter_mismatch"] as const)(
      "reads the %s entry of the log",
      async (reason) => {
        const id = await published();
        await db.insert(workflowTriggerLog).values({ workspaceId: fx.workspaceId, workflowId: id, applicationId: appA, candidateId: fx.candidateA, triggerEvent: "application.created", reason, occurredOn: await workspaceDay(db, fx.workspaceId, new Date()) });
        expect((await answer(id)).codes).toEqual([`log_${reason}`]);
      },
    );

    it("the run-again rule, the open circuit, the creator's permission and nothing at all", async () => {
      const once = await published({}, { runAgain: "once" });
      await db.insert(workflowRuns).values({ workspaceId: fx.workspaceId, workflowId: once, triggerEvent: "application.created", applicationId: appA, candidateId: fx.candidateA, status: "succeeded", startedAt: new Date(Date.now() - 2 * DAY) });
      expect((await answer(once)).codes).toEqual(["already_ran"]);

      const broken = await published();
      await db.update(workflowDefinitions).set({ circuitOpenUntil: new Date(Date.now() + 60_000) }).where(eq(workflowDefinitions.id, broken));
      expect((await answer(broken)).codes).toEqual(["circuit_open_then"]);

      const weak = await publishedWorkflow(fx.workspaceId, fx.users.plain, linearGraph("application.created", [actionStep("add_tag", { label: "seen" })]), { publishedAt: new Date(Date.now() - DAY) });
      expect(await answer(weak)).toMatchObject({ answer: "blocked", codes: ["creator_not_allowed_now"] });

      expect(await answer(await published())).toMatchObject({ answer: "unknown", codes: ["no_reason_recorded"] });
    });

    it("ran, and stopped at a condition", async () => {
      const graph = linearGraph("application.created", [
        { id: "check", type: "condition", tree: [{ type: "leaf", field: { kind: "application", path: "status" }, op: "eq", value: "hired" }] },
      ]);
      const id = await publishedWorkflow(fx.workspaceId, owner, graph);
      const [run] = await db
        .insert(workflowRuns)
        .values({ workspaceId: fx.workspaceId, workflowId: id, triggerEvent: "application.created", applicationId: appA, candidateId: fx.candidateA, status: "skipped", logicalStatus: "stopped" })
        .returning();
      const result = await answer(id);
      expect(result).toMatchObject({ answer: "ran", run: { id: run!.id }, clauses: [{ field: "application.status", result: "no" }] });
      expect(result.codes).toEqual(["condition_not_met"]);
    });

    it("does not count runs about another application", async () => {
      const id = await published();
      await db.insert(workflowRuns).values({ workspaceId: fx.workspaceId, workflowId: id, triggerEvent: "application.created", applicationId: fx.applicationAB.onB, candidateId: fx.candidateAB, status: "succeeded" });
      const result = await explainNotRun(scoped(), { workflowId: id, candidateId: fx.candidateAB });
      expect(result.run).toBeUndefined();
    });
  });

  it("does not turn settings into answers for a candidate that is gone", async () => {
    await db.insert(workspaceSettings).values({ organizationId: fx.workspaceId }).onConflictDoNothing();
    await db.update(candidates).set({ deletedAt: new Date() }).where(and(eq(candidates.id, fx.candidateA), eq(candidates.workspaceId, fx.workspaceId)));
    await expect(explainNotRun(boss(), { workflowId, candidateId: fx.candidateA })).rejects.toMatchObject({ code: "candidateUnavailable" });
    expect((await listPastEvents(boss(), { event: "application.created" })).items.map((item) => item.id)).not.toContain(eventA);
    await db.update(candidates).set({ deletedAt: null }).where(eq(candidates.id, fx.candidateA));
  });
});
