import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import { applications, db, domainEventOutbox, member } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
const mail = vi.hoisted(() => ({
  sendPipelineEmails: vi.fn<
    (workspaceId: string, emails: unknown[]) => Promise<{ queued: number; sent: number; failed: number }>
  >(async () => ({ queued: 0, sent: 0, failed: 0 })),
}));
vi.mock("@/features/pipeline/emails", () => mail);
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));

import { getActionHandler, type ActionContext } from "./registry";

/**
 * The automation actions go through the same transition core as the board and
 * the API: decision stages are routed to reject / hire with the creator's
 * permission, and events carry the canonical payload trigger filters read.
 */
describe.skipIf(!runPipelineIntegration)("automation move_stage / set_status", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    const now = new Date();
    await db.insert(member).values({
      id: `transition-owner-${fx.workspaceId}`,
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "owner",
      createdAt: now,
      updatedAt: now,
    });
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(() => mail.sendPipelineEmails.mockClear());

  async function run(action: "move_stage" | "set_status", input: Record<string, unknown>, applicationId: string, jobId = fx.jobId) {
    const handler = getActionHandler(action);
    const ctx = {
      workspaceId: fx.workspaceId,
      database: db,
      actorUserId: fx.userId,
      triggerEvent: "application.created",
      triggerPayload: { application: { id: applicationId, jobId } },
      effectKey: `effect-${crypto.randomUUID()}`,
      runId: crypto.randomUUID(),
    } as unknown as ActionContext;
    return handler!.run(input, ctx);
  }
  async function row(applicationId: string) {
    const [application] = await db.select().from(applications).where(eq(applications.id, applicationId));
    return application!;
  }

  it("moves by stage kind, resolved once to the job's stage", async () => {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const result = await run("move_stage", { toStageKind: "interview" }, applicationId);
    expect(result.success).toBe(true);
    expect((await row(applicationId)).currentStageId).toBe(fx.stages.interview!.id);
  });

  it("moving into a rejected stage rejects with reason other and no email unless configured", async () => {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.screening!.id });
    const result = await run("move_stage", { toStageKind: "rejected" }, applicationId);
    expect(result.success).toBe(true);
    expect(await row(applicationId)).toMatchObject({
      status: "rejected",
      rejectionReasonCode: "other",
      rejectedById: fx.userId,
    });
    expect(mail.sendPipelineEmails.mock.calls.flatMap((call) => call[1] as unknown[])).toEqual([]);

    const second = await fx.addApplication({ stageId: fx.stages.screening!.id });
    await run(
      "move_stage",
      { toStageKind: "rejected", rejectionReasonCode: "skills_mismatch", sendEmail: true },
      second.applicationId,
    );
    expect((await row(second.applicationId)).rejectionReasonCode).toBe("skills_mismatch");
    expect(mail.sendPipelineEmails.mock.calls.flatMap((call) => call[1] as unknown[])).toHaveLength(1);
  });

  it("set_status rejected keeps its email by default and records the configured reason", async () => {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.screening!.id });
    const result = await run("set_status", { status: "rejected", rejectionReasonCode: "position_filled" }, applicationId);
    expect(result.success).toBe(true);
    expect((await row(applicationId)).rejectionReasonCode).toBe("position_filled");
    expect(mail.sendPipelineEmails.mock.calls.flatMap((call) => call[1] as unknown[])).toHaveLength(1);
  });

  it("emits the same canonical payload as the dashboard, so trigger filters match", async () => {
    const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    await run("move_stage", { toStageKind: "screening" }, applicationId);
    const events = await db
      .select({ name: domainEventOutbox.eventName, payload: domainEventOutbox.payload })
      .from(domainEventOutbox)
      .where(and(eq(domainEventOutbox.aggregateId, applicationId)));
    const stageChanged = events.find((event) => event.name === "application.stage_changed")!;
    expect(stageChanged.payload).toMatchObject({
      application: { id: applicationId, jobId: fx.jobId, candidateId },
      job: { id: fx.jobId },
      toStageKind: "screening",
    });
  });

  it("set_status hired withdraws the candidate's other applications", async () => {
    const other = await fx.addJob();
    const hired = await fx.addApplication({ stageId: fx.stages.offer!.id });
    const [sibling] = await db
      .insert(applications)
      .values({
        workspaceId: fx.workspaceId,
        candidateId: hired.candidateId,
        jobId: other.jobId,
        currentStageId: other.stages.screening!.id,
      })
      .returning({ id: applications.id });
    await fx.addAcceptedOffer(hired.applicationId);
    const result = await run("set_status", { status: "hired" }, hired.applicationId);
    expect(result.success).toBe(true);
    expect((await row(sibling!.id)).status).toBe("withdrawn");
  });

  it("fails a hire without an accepted offer unless the step gives a reason", async () => {
    const hired = await fx.addApplication({ stageId: fx.stages.interview!.id });
    const refused = await run("set_status", { status: "hired" }, hired.applicationId);
    expect(refused).toMatchObject({ success: false });
    expect((await row(hired.applicationId)).status).toBe("active");

    const moved = await run(
      "move_stage",
      { toStageKind: "hired", withoutOfferReason: "Contractor converted to employee" },
      hired.applicationId,
    );
    expect(moved.success).toBe(true);
    expect((await row(hired.applicationId)).status).toBe("hired");
  });
});
