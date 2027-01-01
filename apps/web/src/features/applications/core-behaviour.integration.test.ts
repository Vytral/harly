import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";

import {
  activityEvents,
  applicationStageHistory,
  applications,
  candidatePortalNotifications,
  candidates,
  db,
  domainEventOutbox,
  jobs,
  offers,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

/**
 * What the hiring core writes and in which order it acts, so that a change to
 * its structure cannot change its behaviour.
 */
const trace = vi.hoisted(() => ({ calls: [] as Array<[string, unknown]> }));
const record = vi.hoisted(() => (name: string, value: unknown) => trace.calls.push([name, value]));

vi.mock("@/server/webhooks/emit", () => ({
  webhookOptionsAfterPersist: (persisted: { eventId: string }) => ({
    skipDomainEvent: true,
    eventId: persisted.eventId,
  }),
  emitWebhookEvent: vi.fn(async (_workspaceId: string, name: string, data: unknown) => {
    record(`webhook:${name}`, data);
  }),
}));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async (events: unknown[]) => record("publish", events.length)),
}));
vi.mock("@/features/pipeline/emails", () => ({
  sendPipelineEmails: vi.fn(async (_workspaceId: string, emails: unknown[]) => {
    record("emails", emails);
    return { queued: 0, sent: 0, failed: 0 };
  }),
}));
vi.mock("@/features/interviews/closed-applications", () => ({
  cancelInterviewsOfClosedApplications: vi.fn(async (input: { applicationIds: string[] }) =>
    record("interviews", input.applicationIds),
  ),
}));
vi.mock("@/features/applications/notifications", () => ({
  sendApplicationReceivedEmails: vi.fn(async (email: unknown) => record("receivedEmails", email)),
}));
vi.mock("@/features/applications/intake-jobs", () => ({
  runApplicationIntakeJobs: vi.fn(async (input: unknown) => record("intake", input)),
}));

import { createApplication } from "./create-application";
import { transitionApplications, type ApplicationTransition } from "./transitions";

describe.skipIf(!runPipelineIntegration)("hiring core behaviour (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(() => {
    trace.calls.length = 0;
  });

  const run = (applicationIds: string[], transition: ApplicationTransition) =>
    transitionApplications({
      workspaceId: fx.workspaceId,
      actor: allowAllActor(fx.userId),
      applicationIds,
      transition,
    });
  const names = () => trace.calls.map(([name]) => name);
  const value = <T>(name: string) => trace.calls.find(([called]) => called === name)![1] as T;
  const row = async (id: string) =>
    (await db.select().from(applications).where(eq(applications.id, id)))[0]!;
  const activity = async (id: string) =>
    (
      await db.select().from(activityEvents).where(eq(activityEvents.entityId, id))
    )
      .map(({ type, actorId, metadata }) => ({ type, actorId, metadata }))
      .sort((a, b) => a.type.localeCompare(b.type));
  const notices = (candidateId: string) =>
    db
      .select()
      .from(candidatePortalNotifications)
      .where(eq(candidatePortalNotifications.candidateId, candidateId));
  const eventNames = async (id: string) =>
    (
      await db
        .select({ name: domainEventOutbox.eventName })
        .from(domainEventOutbox)
        .where(eq(domainEventOutbox.aggregateId, id))
    )
      .map((event) => event.name)
      .sort();

  it("appends a bulk move in application id order and applies a board order", async () => {
    const { stages } = await fx.addJob();
    const jobId = stages.screening!.jobId;
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      ids.push((await fx.addApplication({ jobId, stageId: stages.screening!.id })).applicationId);
    }
    const sorted = [...ids].sort();

    await run([...sorted].reverse(), { kind: "move", toStageId: stages.interview!.id });
    const moved = await Promise.all(sorted.map(row));
    expect(moved.map((item) => item.pipelineOrder)).toEqual([1, 2, 3]);

    const order = [sorted[2]!, sorted[0]!, sorted[1]!];
    trace.calls.length = 0;
    await run([sorted[2]!], {
      kind: "move",
      toStageId: stages.interview!.id,
      orderedApplicationIds: order,
    });
    expect((await Promise.all(order.map(row))).map((item) => item.pipelineOrder)).toEqual([1, 2, 3]);
    // A reorder announces nothing.
    expect(names()).toEqual(["publish", "interviews", "emails"]);
    expect(value("publish")).toBe(0);
  });

  it("rejects: writes, then publishes, webhooks, interviews and email in that order", async () => {
    const { applicationId, candidateId } = await fx.addApplication({
      stageId: fx.stages.screening!.id,
    });
    await run([applicationId], {
      kind: "reject",
      rejection: { reasonCode: "other", sendEmail: true },
    });

    expect(names()).toEqual([
      "publish",
      "webhook:application.stage_changed",
      "webhook:application.status_changed",
      "webhook:application.rejected",
      "interviews",
      "emails",
    ]);
    expect(value("interviews")).toEqual([applicationId]);
    expect(value<Array<Record<string, unknown>>>("emails")).toEqual([
      expect.objectContaining({ type: "rejected", applicationId, stageId: fx.stages.rejected!.id }),
    ]);
    expect(value<Array<{ sendAt?: Date }>>("emails")[0]!.sendAt).toBeUndefined();
    expect(await activity(applicationId)).toEqual([
      {
        type: "application.rejected",
        actorId: fx.userId,
        metadata: {
          status: "rejected",
          reasonCode: "other",
          reasonLabel: expect.any(String),
          emailSent: true,
          templateId: null,
        },
      },
      {
        type: "stage.changed",
        actorId: fx.userId,
        metadata: {
          fromStageId: fx.stages.screening!.id,
          toStageId: fx.stages.rejected!.id,
          status: "rejected",
          candidateEmail: { send: true, sendAt: null },
          source: "status_change",
        },
      },
    ]);
    expect(await eventNames(applicationId)).toEqual([
      "application.rejected",
      "application.stage_changed",
      "application.status_changed",
    ]);
    const [notice] = await notices(candidateId);
    expect(notice).toMatchObject({
      type: "application_rejected",
      href: `/portal/applications/${applicationId}`,
      metadata: { applicationId, status: "rejected" },
    });
  });

  it("holds a delayed rejection from the email and the portal alike", async () => {
    const { applicationId, candidateId } = await fx.addApplication({
      stageId: fx.stages.screening!.id,
    });
    const before = Date.now();
    await run([applicationId], {
      kind: "reject",
      rejection: { reasonCode: "other", sendEmail: true, emailDelayHours: 4 },
    });

    const sendAt = value<Array<{ sendAt: Date }>>("emails")[0]!.sendAt;
    expect(sendAt.getTime()).toBeGreaterThanOrEqual(before + 4 * 3_600_000);
    const [notice] = await notices(candidateId);
    expect(notice!.createdAt).toEqual(sendAt);
    const rejected = (await activity(applicationId)).find(
      (entry) => entry.type === "application.rejected",
    )!;
    expect(rejected.metadata).toMatchObject({
      candidateNoticeAt: sendAt.toISOString(),
      emailEventId: expect.any(String),
      previousUpdatedAt: expect.any(String),
    });

    await run([applicationId], { kind: "reactivate", sendEmail: false });
    expect(await notices(candidateId)).toEqual([]);
  });

  it("does nothing when the application is already there", async () => {
    const { applicationId } = await fx.addApplication({
      stageId: fx.stages.rejected!.id,
      status: "rejected",
    });
    const before = await row(applicationId);
    const result = await run([applicationId], {
      kind: "reject",
      rejection: { reasonCode: "other", sendEmail: true },
    });

    expect(result.applications[0]!.changed).toBe(false);
    expect(await row(applicationId)).toEqual(before);
    expect(await activity(applicationId)).toEqual([]);
    expect(await eventNames(applicationId)).toEqual([]);
    expect(names()).toEqual(["publish", "interviews", "emails"]);
  });

  it("hires: closes offers, withdraws siblings after the hire, and tells nothing about them", async () => {
    const other = await fx.addJob();
    const { applicationId, candidateId } = await fx.addApplication({
      stageId: fx.stages.offer!.id,
    });
    await fx.addAcceptedOffer(applicationId);
    const [sibling] = await db
      .insert(applications)
      .values({
        workspaceId: fx.workspaceId,
        candidateId,
        jobId: other.jobId,
        currentStageId: other.stages.interview!.id,
      })
      .returning({ id: applications.id });
    const siblingId = sibling!.id;
    const [draft] = await db
      .insert(offers)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: siblingId,
        candidateId,
        jobId: other.jobId,
        status: "draft",
        title: "Draft",
        createdById: fx.userId,
      })
      .returning({ id: offers.id });

    await run([applicationId], { kind: "hire" });

    expect(
      trace.calls
        .filter(([name]) => name.startsWith("webhook:application."))
        .map(([name, data]) => [
          name.slice("webhook:application.".length),
          (data as { application: { id: string } }).application.id,
        ]),
    ).toEqual([
      ["stage_changed", applicationId],
      ["status_changed", applicationId],
      ["hired", applicationId],
      ["stage_changed", siblingId],
      ["status_changed", siblingId],
      ["withdrawn", siblingId],
    ]);
    expect(value("interviews")).toEqual([applicationId, siblingId]);
    expect(value("emails")).toEqual([]);
    const [closed] = await db.select().from(offers).where(eq(offers.id, draft!.id));
    expect(closed!.status).toBe("withdrawn");
    expect((await notices(candidateId)).map((notice) => notice.type)).toEqual(["application_hired"]);
    expect((await activity(siblingId)).find((e) => e.type === "application.withdrawn")).toEqual({
      type: "application.withdrawn",
      actorId: null,
      metadata: {
        status: "withdrawn",
        reason: "hired_for_another_role",
        hiredApplicationId: applicationId,
        hiredJobId: fx.jobId,
      },
    });
  });

  it("creates: appends to the entry stage, then webhooks, emails and follow-ups", async () => {
    const { jobId, stages } = await fx.addJob();
    await db
      .update(jobs)
      .set({ applicationConfig: { resumeRequired: false, questions: [] } })
      .where(eq(jobs.id, jobId));
    const submit = () =>
      createApplication({
        workspaceId: fx.workspaceId,
        jobId,
        channel: "public_form",
        candidate: {
          kind: "profile",
          values: {
            firstName: "Ada",
            lastName: "Lovelace",
            email: `ada-${randomUUID()}@example.test`,
            educationEntries: [],
            experienceEntries: [],
            questionAnswers: {},
          } as never,
        },
      });
    const first = await submit();
    trace.calls.length = 0;
    const second = await submit();
    if (!first.ok || !second.ok) throw new Error("refused");
    await vi.waitFor(() => expect(names()).toContain("intake"));

    expect(names()).toEqual([
      "publish",
      "webhook:application.created",
      "receivedEmails",
      "intake",
    ]);
    const created = await Promise.all(
      [first.application.id, second.application.id].map(row),
    );
    expect(created.map((item) => item.pipelineOrder)).toEqual([1, 2]);
    expect(created[0]!.currentStageId).toBe(created[1]!.currentStageId);
    expect(Object.values(stages).map((stage) => stage!.id)).toContain(created[0]!.currentStageId);
    expect(await eventNames(second.application.id)).toEqual(["application.created"]);
    expect((await activity(second.application.id)).map((entry) => entry.type)).toEqual([
      "application.created",
    ]);
    const history = await db
      .select()
      .from(applicationStageHistory)
      .where(eq(applicationStageHistory.applicationId, second.application.id))
      .orderBy(asc(applicationStageHistory.createdAt));
    expect(history).toEqual([
      expect.objectContaining({ fromStageId: null, toStageId: created[1]!.currentStageId }),
    ]);
    expect(
      await db
        .select({ id: candidates.id })
        .from(candidates)
        .where(
          and(
            eq(candidates.workspaceId, fx.workspaceId),
            inArray(candidates.id, [first.candidate.id, second.candidate.id]),
          ),
        ),
    ).toHaveLength(2);
  });
});
