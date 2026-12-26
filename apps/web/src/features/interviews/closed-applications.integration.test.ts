import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import { applications, db, emailOutbox, interviews, jobStages } from "@harly/db";

import { runPipelineIntegration } from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});

import { transitionApplications } from "@/features/applications/transitions";

import { replaceInterviewParticipants } from "./participants";
import { sendInterviewReminders } from "./reminders";
import { createInterviewFixture, type InterviewFixture } from "./test-fixture";

const HOUR = 3_600_000;

describe.skipIf(!runPipelineIntegration)("interviews of a closed application (database)", () => {
  let fx: InterviewFixture;
  let lead: string;
  let applicationId: string;
  let candidateId: string;

  beforeAll(async () => {
    fx = await createInterviewFixture();
    lead = await fx.addMember();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(async () => {
    ({ applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.interview!.id }));
  });

  async function interview(scheduledAt: Date) {
    const [row] = await db
      .insert(interviews)
      .values({ workspaceId: fx.workspaceId, applicationId, candidateId, jobId: fx.jobId, interviewerId: lead, scheduledAt })
      .returning();
    await replaceInterviewParticipants(db, { workspaceId: fx.workspaceId, interviewId: row!.id, leadId: lead, panelIds: [] });
    return row!.id;
  }
  const read = async (id: string) => (await db.select().from(interviews).where(eq(interviews.id, id)))[0]!;
  const emails = async (id: string) =>
    (await db.select().from(emailOutbox).where(eq(emailOutbox.workspaceId, fx.workspaceId))).filter(
      (row) => (row.payload as { interviewId?: string }).interviewId === id,
    );

  it("cancels upcoming interviews when the application is rejected and tells both sides", async () => {
    const upcoming = await interview(new Date(Date.now() + 12 * HOUR));
    const past = await interview(new Date(Date.now() - 12 * HOUR));

    await transitionApplications({
      workspaceId: fx.workspaceId,
      actor: allowAllActor(fx.userId),
      applicationIds: [applicationId],
      transition: { kind: "reject", rejection: { reasonCode: "other", sendEmail: false } },
    });

    expect((await read(upcoming)).status).toBe("canceled");
    // The team still has to say whether this one took place.
    expect((await read(past)).status).toBe("scheduled");
    const queued = await emails(upcoming);
    expect(queued.map((row) => row.kind)).toContain("interview.canceled");
    expect(queued.some((row) => row.kind === "interview.interviewer")).toBe(true);
  });

  it("cancels upcoming interviews when the application is withdrawn", async () => {
    const id = await interview(new Date(Date.now() + 48 * HOUR));
    await transitionApplications({
      workspaceId: fx.workspaceId,
      actor: allowAllActor(fx.userId),
      applicationIds: [applicationId],
      transition: { kind: "withdraw" },
    });
    expect((await read(id)).status).toBe("canceled");
  });

  it("keeps the interview when the application only changes stage", async () => {
    const id = await interview(new Date(Date.now() + 48 * HOUR));
    const [offer] = await db
      .select({ id: jobStages.id })
      .from(jobStages)
      .where(and(eq(jobStages.jobId, fx.jobId), eq(jobStages.kind, "offer")));
    await transitionApplications({
      workspaceId: fx.workspaceId,
      actor: allowAllActor(fx.userId),
      applicationIds: [applicationId],
      transition: { kind: "move", toStageId: offer!.id },
    });
    expect((await read(id)).status).toBe("scheduled");
  });

  it("never reminds of an interview left behind by an application closed before the upgrade", async () => {
    const id = await interview(new Date(Date.now() + 12 * HOUR));
    await db.update(applications).set({ status: "rejected" }).where(eq(applications.id, applicationId));
    await sendInterviewReminders();
    expect((await read(id)).reminderSentAt).toBeNull();
    expect(await emails(id)).toHaveLength(0);
  });
});
