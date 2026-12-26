import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { candidateStageUpdateSubject } from "@harly/emails";
import { candidates, db, jobs, jobStages } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

vi.mock("@/server/webhooks/emit", () => ({
  emitWebhookEvent: vi.fn(async () => undefined),
  webhookOptionsAfterPersist: (persisted: { eventId: string }) => ({
    skipDomainEvent: true,
    eventId: persisted.eventId,
  }),
}));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));
const mail = vi.hoisted(() => ({
  sendPipelineEmails: vi.fn(async (_workspaceId: string, emails: unknown[]) => ({
    queued: emails.length,
    sent: emails.length,
    failed: 0,
  })),
}));
vi.mock("@/features/pipeline/emails", () => mail);

import { transitionApplications } from "@/features/applications/transitions";
import { previewStageUpdateEmail, sendStageUpdateForLastMove } from "./stage-notify";

describe.skipIf(!runPipelineIntegration)("emailing a quiet move afterwards (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(() => {
    mail.sendPipelineEmails.mockClear();
  });

  async function moveQuietly(applicationId: string, toStageId: string) {
    await transitionApplications({
      workspaceId: fx.workspaceId,
      actor: allowAllActor(fx.userId),
      applicationIds: [applicationId],
      transition: { kind: "move", toStageId, notifyCandidate: false },
    });
    // The quiet move itself queued no email.
    const queued = mail.sendPipelineEmails.mock.calls.flatMap((call) => call[1] as unknown[]);
    expect(queued).toEqual([]);
    mail.sendPipelineEmails.mockClear();
  }

  async function quietMove(fromStageId: string, toStageId: string) {
    const { applicationId } = await fx.addApplication({ stageId: fromStageId });
    await moveQuietly(applicationId, toStageId);
    return applicationId;
  }

  function send(applicationId: string, stageId: string) {
    return sendStageUpdateForLastMove({
      workspaceId: fx.workspaceId,
      applicationId,
      stageId,
      actorUserId: fx.userId,
    });
  }

  it("emails the stage update for the move the recruiter just made, keyed on that move", async () => {
    const applicationId = await quietMove(fx.stages.applied!.id, fx.stages.interview!.id);
    expect(await send(applicationId, fx.stages.interview!.id)).toEqual({ sent: true, emailWarning: undefined });
    expect(mail.sendPipelineEmails).toHaveBeenCalledTimes(1);
    const emails = mail.sendPipelineEmails.mock.calls[0]![1] as Array<Record<string, unknown>>;
    expect(emails).toEqual([
      expect.objectContaining({ type: "stage", applicationId, stageId: fx.stages.interview!.id, stageName: "Interview" }),
    ]);
    expect(typeof emails[0]!.eventId).toBe("string");
  });

  it("does not email once the candidate has moved on", async () => {
    const applicationId = await quietMove(fx.stages.applied!.id, fx.stages.screening!.id);
    await moveQuietly(applicationId, fx.stages.interview!.id);
    expect(await send(applicationId, fx.stages.screening!.id)).toEqual({ sent: false, reason: "notCurrent" });
    expect(mail.sendPipelineEmails).not.toHaveBeenCalled();
  });

  it("does not email for a backward move or a stage with updates off", async () => {
    const backward = await quietMove(fx.stages.interview!.id, fx.stages.screening!.id);
    expect(await send(backward, fx.stages.screening!.id)).toEqual({ sent: false, reason: "notAvailable" });

    await db
      .update(jobStages)
      .set({ emailConfig: { candidateUpdatesEnabled: false } })
      .where(eq(jobStages.id, fx.stages.offer!.id));
    const off = await quietMove(fx.stages.applied!.id, fx.stages.offer!.id);
    expect(await send(off, fx.stages.offer!.id)).toEqual({ sent: false, reason: "notAvailable" });
    await db
      .update(jobStages)
      .set({ emailConfig: { candidateUpdatesEnabled: true } })
      .where(eq(jobStages.id, fx.stages.offer!.id));
    expect(mail.sendPipelineEmails).not.toHaveBeenCalled();
  });

  it("previews the subject with the stage named as the candidate will read it", async () => {
    const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    await db.update(candidates).set({ preferredEmailLocale: "es" }).where(eq(candidates.id, candidateId));
    const [job] = await db.select({ title: jobs.title }).from(jobs).where(eq(jobs.id, fx.jobId));
    const preview = (stageId: string) =>
      previewStageUpdateEmail({ workspaceId: fx.workspaceId, applicationId, stageId });
    const subject = (stageName: string) =>
      candidateStageUpdateSubject({ jobTitle: job!.title, stageName, locale: "es" });

    expect((await preview(fx.stages.interview!.id))?.subject).toBe(subject("Entrevista"));
    await db.update(jobStages).set({ publicName: "Meet the team" }).where(eq(jobStages.id, fx.stages.interview!.id));
    expect((await preview(fx.stages.interview!.id))?.subject).toBe(subject("Meet the team"));
    await db.update(jobStages).set({ publicName: null }).where(eq(jobStages.id, fx.stages.interview!.id));
  });

  it("reports an unknown application", async () => {
    expect(await send("00000000-0000-4000-8000-000000000000", fx.stages.interview!.id)).toEqual({
      sent: false,
      reason: "notFound",
    });
  });
});
