import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { eq } from "drizzle-orm";

import { ApiError } from "@harly/api";
import { db, jobStages, offers } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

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

import {
  hireApplicationForApi,
  moveApplicationStageForApi,
  rejectApplicationForApi,
  setApplicationStatusForWorkflow,
} from "./service";
import { TransitionError } from "./transitions";

/** REST and automation entry points: defaults, typed errors and permission. */
describe.skipIf(!runPipelineIntegration)("application service transitions (database)", () => {
  let fx: PipelineFixture;
  const sentEmails = () =>
    mail.sendPipelineEmails.mock.calls.flatMap((call) => call[1] as Array<{ type: string }>);

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(() => mail.sendPipelineEmails.mockClear());

  const actor = () => allowAllActor(fx.userId);

  it("rejects without a body as before: reason other, rejection email sent", async () => {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.screening!.id });
    const updated = await rejectApplicationForApi({ workspaceId: fx.workspaceId, applicationId, actor: actor() });
    expect(updated.status).toBe("rejected");
    expect(sentEmails()).toEqual([expect.objectContaining({ type: "rejected" })]);
  });

  it("rejects with the reason, note and silence the body asks for", async () => {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.screening!.id });
    const updated = await rejectApplicationForApi({
      workspaceId: fx.workspaceId,
      applicationId,
      actor: actor(),
      rejection: { reasonCode: "salary_expectations", note: "Out of range", sendEmail: false },
    });
    expect(updated.status).toBe("rejected");
    expect(sentEmails()).toEqual([]);
  });

  it("answers an unknown reason with a 422, an unknown application with a 404", async () => {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.screening!.id });
    await expect(
      rejectApplicationForApi({
        workspaceId: fx.workspaceId,
        applicationId,
        actor: actor(),
        rejection: { reasonCode: "made_up" },
      }),
    ).rejects.toMatchObject({ code: "unprocessable" });
    await expect(
      hireApplicationForApi({
        workspaceId: fx.workspaceId,
        applicationId: "00000000-0000-4000-8000-000000000000",
        actor: actor(),
      }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("moving into a rejected stage rejects it with reason other and no email", async () => {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.screening!.id });
    const updated = await moveApplicationStageForApi({
      workspaceId: fx.workspaceId,
      applicationId,
      toStageId: fx.stages.rejected!.id,
      actor: actor(),
    });
    expect(updated.status).toBe("rejected");
    expect(sentEmails()).toEqual([]);
  });

  describe("a move into an offer stage nobody chose to announce", () => {
    /** A second job whose offer stage and a decoy have misleading names: only `kind` may decide. */
    async function jobWithMisleadingNames() {
      const job = await fx.addJob();
      await db.update(jobStages).set({ name: "Final chat" }).where(eq(jobStages.id, job.stages.offer!.id));
      await db.update(jobStages).set({ name: "Offer" }).where(eq(jobStages.id, job.stages.interview!.id));
      return job;
    }
    async function moveInto(kind: "offer" | "interview", withOffer?: "draft" | "sent") {
      const job = await jobWithMisleadingNames();
      const { applicationId, candidateId } = await fx.addApplication({
        stageId: job.stages.applied!.id,
        jobId: job.jobId,
      });
      if (withOffer) {
        await db.insert(offers).values({
          workspaceId: fx.workspaceId,
          applicationId,
          candidateId,
          jobId: job.jobId,
          status: withOffer,
          title: "Fixture offer",
          createdById: fx.userId,
        });
      }
      const updated = await moveApplicationStageForApi({
        workspaceId: fx.workspaceId,
        applicationId,
        toStageId: job.stages[kind]!.id,
        actor: actor(),
      });
      expect(updated.currentStageId).toBe(job.stages[kind]!.id);
    }

    it("does not tell the candidate about an offer that has not been sent", async () => {
      await moveInto("offer");
      expect(sentEmails()).toEqual([]);
      await moveInto("offer", "draft");
      expect(sentEmails()).toEqual([]);
    });

    it("keeps the stage setting once the offer has been sent", async () => {
      await moveInto("offer", "sent");
      expect(sentEmails()).toEqual([expect.objectContaining({ type: "stage" })]);
    });

    it("still announces a stage that is only named Offer", async () => {
      await moveInto("interview");
      expect(sentEmails()).toEqual([expect.objectContaining({ type: "stage", stageName: "Offer" })]);
    });
  });

  it("answers a permission refusal with a 403 and writes nothing", async () => {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.screening!.id });
    await fx.addAcceptedOffer(applicationId);
    const denied = {
      userId: fx.userId,
      authorize: async () => {
        throw new TransitionError("permissionDenied", "missing scope");
      },
    };
    const error = await moveApplicationStageForApi({
      workspaceId: fx.workspaceId,
      applicationId,
      toStageId: fx.stages.hired!.id,
      actor: denied,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: "forbidden" });
    const again = await hireApplicationForApi({ workspaceId: fx.workspaceId, applicationId, actor: actor() });
    expect(again.status).toBe("hired");
  });

  it("answers a hire without an accepted offer with 422 offer_required, and hires with a reason", async () => {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.interview!.id });
    const refused = await hireApplicationForApi({
      workspaceId: fx.workspaceId,
      applicationId,
      actor: actor(),
    }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused).toMatchObject({ code: "unprocessable", details: { code: "offer_required" } });
    const moved = await moveApplicationStageForApi({
      workspaceId: fx.workspaceId,
      applicationId,
      toStageId: fx.stages.hired!.id,
      actor: actor(),
    }).catch((e: unknown) => e);
    expect(moved).toMatchObject({ code: "unprocessable", details: { code: "offer_required" } });

    const hired = await hireApplicationForApi({
      workspaceId: fx.workspaceId,
      applicationId,
      actor: actor(),
      withoutOfferReason: "Rehire of a former employee",
    });
    expect(hired.status).toBe("hired");
  });

  it("answers a stage of another job with a 422", async () => {
    const other = await fx.addJob();
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.screening!.id });
    await expect(
      moveApplicationStageForApi({
        workspaceId: fx.workspaceId,
        applicationId,
        toStageId: other.stages.screening!.id,
        actor: actor(),
      }),
    ).rejects.toMatchObject({ code: "unprocessable" });
  });

  it("reactivates from a workflow without emailing the candidate", async () => {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.interview!.id });
    await rejectApplicationForApi({
      workspaceId: fx.workspaceId,
      applicationId,
      actor: actor(),
      rejection: { sendEmail: false },
    });
    mail.sendPipelineEmails.mockClear();
    const updated = await setApplicationStatusForWorkflow({
      workspaceId: fx.workspaceId,
      applicationId,
      status: "active",
      actor: actor(),
      retryOnConflict: true,
    });
    expect(updated.status).toBe("active");
    expect(sentEmails()).toEqual([]);
  });
});
