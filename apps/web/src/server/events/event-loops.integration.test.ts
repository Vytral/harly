/**
 * What an automation causes must not start it again, however long after and by
 * whatever way the event travels: five simulated days, one run.
 */
import { randomUUID } from "node:crypto";

import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  db,
  domainEventOutbox,
  emailOutbox,
  mailMessages,
  tasks,
  webhookDeliveries,
  webhookEndpoints,
  workflowRuns,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => {},
}));
vi.mock("@/server/webhooks/dispatch", () => ({ dispatchDueWebhooks: vi.fn(async () => undefined) }));

import { dispatchWorkflowEventsFromOutbox } from "@/features/automations/dispatch";
import { actionStep, linearGraph, publishedWorkflow } from "@/features/automations/explain/testing.fixtures";
import { runWorkflowV2 } from "@/features/automations/runtime/worker";
import { onInboundCandidateMessage } from "@/features/candidate-messages/inbound";
import { notifyDueTasks } from "@/features/tasks/due-reminders";
import { recordOutboundConversation } from "@/lib/email/kinds/shared";
import { announceDeliveryFailure } from "@/server/events/product-events";

const DAY = 86_400_000;

describe.skipIf(!runPipelineIntegration)("automations do not feed themselves", () => {
  const fixtures: InterviewFixture[] = [];

  let fx: InterviewFixture;
  beforeEach(async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", process.env.BETTER_AUTH_SECRET ?? "loops-test-secret-long-enough");
    fx = await createInterviewFixture();
    fixtures.push(fx);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    for (const fixture of fixtures) {
      await db.delete(workflowRuns).where(eq(workflowRuns.workspaceId, fixture.workspaceId));
      await fixture.cleanup();
    }
  });

  const runsOf = (workflowId: string) => db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, workflowId));

  /** Dispatch what is waiting and run what it queued, as the scheduled jobs do. */
  async function work(workflowId: string) {
    for (let round = 0; round < 3; round += 1) {
      await dispatchWorkflowEventsFromOutbox(500);
      for (const run of await runsOf(workflowId)) {
        if (run.logicalStatus === "queued") await runWorkflowV2(run.id);
      }
    }
  }

  /** A day passes for everything the guards date. */
  async function aDayLater() {
    for (const [table, column] of [
      ["domain_event_outbox", "created_at"],
      ["workflow_runs", "created_at"],
      ["email_outbox", "sent_at"],
      ["mail_messages", "received_at"],
    ] as const) {
      await db.execute(
        sql.raw(`update "${table}" set "${column}" = "${column}" - interval '25 hours' where workspace_id = '${fx.workspaceId}'`),
      );
    }
  }

  it("task.due: the task it creates, due today, starts nothing", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const workflow = await publishedWorkflow(
      fx.workspaceId,
      fx.userId,
      linearGraph("task.due", [actionStep("create_task", { title: "Follow up", dueDate: today })]),
    );
    await db.insert(tasks).values({
      workspaceId: fx.workspaceId,
      title: "First",
      ownerId: fx.userId,
      createdById: fx.userId,
      candidateId: fx.candidateId,
      applicationId: fx.applicationId,
      jobId: fx.jobId,
      dueDate: new Date(`${today}T00:00:00Z`),
    });
    for (let day = 0; day < 5; day += 1) {
      await notifyDueTasks(new Date(Date.now() + day * DAY));
      await work(workflow);
      await aDayLater();
    }
    expect(await runsOf(workflow)).toHaveLength(1);
    // The task the run made was reported, with the run as its cause.
    const due = await db
      .select({ parent: domainEventOutbox.automationParentRunId })
      .from(domainEventOutbox)
      .where(and(eq(domainEventOutbox.workspaceId, fx.workspaceId), eq(domainEventOutbox.eventName, "task.due")));
    expect(due.filter((event) => event.parent)).not.toHaveLength(0);
  }, 60_000);

  /** The automation's queued email leaves, or does not. */
  const automationEmails = () =>
    db
      .select()
      .from(emailOutbox)
      .where(and(eq(emailOutbox.workspaceId, fx.workspaceId), eq(emailOutbox.kind, "automation.email")));

  it("email.delivery_failed: the email it answers with may fail every day", async () => {
    const workflow = await publishedWorkflow(
      fx.workspaceId,
      fx.userId,
      linearGraph("email.delivery_failed", [actionStep("send_email", { subject: "Again", body: "<p>Hello</p>" })]),
    );
    const [first] = await db
      .insert(emailOutbox)
      .values({
        workspaceId: fx.workspaceId,
        kind: "stage_change",
        payload: {},
        status: "failed",
        candidateId: fx.candidateId,
        applicationId: fx.applicationId,
      })
      .returning({ id: emailOutbox.id });
    let failing = first!.id;
    for (let day = 0; day < 5; day += 1) {
      await announceDeliveryFailure({ workspaceId: fx.workspaceId, outboxId: failing, problem: "failed" });
      await work(workflow);
      const [queued] = await automationEmails();
      if (queued) {
        await db.update(emailOutbox).set({ status: "failed" }).where(eq(emailOutbox.id, queued.id));
        failing = queued.id;
      }
      await aDayLater();
    }
    expect(await runsOf(workflow)).toHaveLength(1);
  }, 60_000);

  it("candidate.message_received: an auto-responder to its answer gets no second answer", async () => {
    const workflow = await publishedWorkflow(
      fx.workspaceId,
      fx.userId,
      linearGraph("candidate.message_received", [actionStep("send_email", { subject: "Thanks", body: "<p>Got it</p>" })]),
    );
    const receive = (threadId: string) =>
      db.transaction((tx) =>
        onInboundCandidateMessage(
          {
            workspaceId: fx.workspaceId,
            candidateId: fx.candidateId,
            threadId,
            messageId: randomUUID(),
            channel: "provider",
          },
          tx,
        ),
      );
    let threadId: string = randomUUID();
    for (let day = 0; day < 5; day += 1) {
      await receive(threadId);
      await work(workflow);
      for (const queued of (await automationEmails()).filter((email) => email.status !== "sent")) {
        await db.update(emailOutbox).set({ status: "sent", sentAt: new Date() }).where(eq(emailOutbox.id, queued.id));
        await recordOutboundConversation({
          workspaceId: fx.workspaceId,
          toEmail: (queued.payload as { to: string }).to,
          subject: "Thanks",
          delivered: { messageId: "<x@example.test>", from: "team@example.test", text: "Got it" },
          outboxRowId: queued.id,
          candidateId: fx.candidateId,
        });
        const [recorded] = await db
          .select({ threadId: mailMessages.threadId })
          .from(mailMessages)
          .where(and(eq(mailMessages.workspaceId, fx.workspaceId), eq(mailMessages.direction, "outbound")));
        threadId = recorded!.threadId;
      }
      await aDayLater();
    }
    expect(await runsOf(workflow)).toHaveLength(1);
  }, 60_000);

  const receiveReply = (threadId: string) =>
    db.transaction((tx) =>
      onInboundCandidateMessage(
        {
          workspaceId: fx.workspaceId,
          candidateId: fx.candidateId,
          threadId,
          messageId: randomUUID(),
          channel: "provider",
        },
        tx,
      ),
    );

  it("three replies start another automation three times, and the sender's not again", async () => {
    const sender = await publishedWorkflow(
      fx.workspaceId,
      fx.userId,
      linearGraph("candidate.message_received", [actionStep("send_email", { subject: "Thanks", body: "<p>Got it</p>" })]),
    );
    await receiveReply(randomUUID());
    await work(sender);
    const [queued] = await automationEmails();
    await db.update(emailOutbox).set({ status: "sent", sentAt: new Date() }).where(eq(emailOutbox.id, queued!.id));
    await recordOutboundConversation({
      workspaceId: fx.workspaceId,
      toEmail: (queued!.payload as { to: string }).to,
      subject: "Thanks",
      delivered: { messageId: "<x@example.test>", from: "team@example.test", text: "Got it" },
      outboxRowId: queued!.id,
      candidateId: fx.candidateId,
    });
    const [sent] = await db
      .select({ threadId: mailMessages.threadId })
      .from(mailMessages)
      .where(and(eq(mailMessages.workspaceId, fx.workspaceId), eq(mailMessages.direction, "outbound")));
    const other = await publishedWorkflow(
      fx.workspaceId,
      fx.userId,
      linearGraph("candidate.message_received", [actionStep("create_task", { title: "Answer the reply" })]),
    );
    for (let reply = 0; reply < 3; reply += 1) {
      await receiveReply(sent!.threadId);
      await work(other);
    }
    expect(await runsOf(other)).toHaveLength(3);
    expect(await runsOf(sender)).toHaveLength(1);
  }, 60_000);

  it("two tasks one run creates come due as two runs", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + DAY).toISOString().slice(0, 10);
    const creator = await publishedWorkflow(
      fx.workspaceId,
      fx.userId,
      linearGraph("application.hired", [
        actionStep("create_task", { title: "First", dueDate: today }),
        actionStep("create_task", { title: "Second", dueDate: tomorrow }, "second"),
      ]),
    );
    const follower = await publishedWorkflow(
      fx.workspaceId,
      fx.userId,
      linearGraph("task.due", [actionStep("create_task", { title: "Look" })]),
    );
    const { dispatchWorkflowEvent } = await import("@/features/automations/dispatch");
    await dispatchWorkflowEvent(fx.workspaceId, "application.hired", {
      application: { id: fx.applicationId },
      candidate: { id: fx.candidateId },
    });
    await work(creator);
    // One day after the other, so that the second finds the first run already there.
    await notifyDueTasks(new Date());
    await work(follower);
    await notifyDueTasks(new Date(Date.now() + DAY));
    await work(follower);
    const [made] = await runsOf(creator);
    const due = await db
      .select({ parent: domainEventOutbox.automationParentRunId })
      .from(domainEventOutbox)
      .where(and(eq(domainEventOutbox.workspaceId, fx.workspaceId), eq(domainEventOutbox.eventName, "task.due")));
    // Both come from the one run.
    expect(due.map((event) => event.parent)).toEqual([made!.id, made!.id]);
    expect(await runsOf(follower)).toHaveLength(2);
    expect(await runsOf(creator)).toHaveLength(1);
  }, 60_000);

  it("automation.run_failed: its webhook names the run behind it", async () => {
    await db.insert(webhookEndpoints).values({
      workspaceId: fx.workspaceId,
      url: "https://hooks.example.invalid/harly",
      secretCiphertext: "x",
      secretIv: "x",
      secretTag: "x",
      events: ["automation.run_failed"],
    });
    const workflow = await publishedWorkflow(
      fx.workspaceId,
      fx.userId,
      linearGraph("application.hired", [actionStep("move_stage", { stageId: randomUUID() })]),
    );
    const { dispatchWorkflowEvent } = await import("@/features/automations/dispatch");
    await dispatchWorkflowEvent(fx.workspaceId, "application.hired", {
      application: { id: fx.applicationId },
      candidate: { id: fx.candidateId },
    });
    for (let day = 0; day < 5; day += 1) {
      await work(workflow);
      await aDayLater();
    }
    const runs = await runsOf(workflow);
    expect(runs).toHaveLength(1);
    const sent = await db
      .select({ payload: webhookDeliveries.payload })
      .from(webhookDeliveries)
      .where(inArray(webhookDeliveries.workspaceId, [fx.workspaceId]));
    expect(sent.map((row) => (row.payload as { parentRunId: string }).parentRunId)).toEqual([runs[0]!.id]);
  }, 60_000);
});
