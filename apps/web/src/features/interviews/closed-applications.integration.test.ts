import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import {
  activityEvents,
  applications,
  candidatePortalNotifications,
  db,
  emailOutbox,
  interviews,
  jobStages,
} from "@harly/db";

import { runPipelineIntegration } from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});

import { transitionApplications } from "@/features/applications/transitions";

import { cancelInterviewsAfterRejectionNotice } from "./closed-applications";
import { updateInterview } from "./lifecycle";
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

  describe("while a delayed rejection email waits", () => {
    const change = (transition: Parameters<typeof transitionApplications>[0]["transition"]) =>
      transitionApplications({
        workspaceId: fx.workspaceId,
        actor: allowAllActor(fx.userId),
        applicationIds: [applicationId],
        transition,
      });
    const rejectIn24Hours = () =>
      change({
        kind: "reject",
        rejection: { reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours: 24 },
      });
    const rejectionEmail = and(
      eq(emailOutbox.kind, "pipeline.rejected"),
      sql`${emailOutbox.payload}->>'applicationId' = ${sql.placeholder("id")}`,
    );
    const setEmail = (values: Partial<typeof emailOutbox.$inferInsert>) =>
      db.update(emailOutbox).set(values).where(rejectionEmail).prepare("set_rejection_email").execute({ id: applicationId });
    const noticeWasDue = (minutesAgo: number) =>
      db
        .update(activityEvents)
        .set({
          metadata: sql`${activityEvents.metadata} || jsonb_build_object('candidateNoticeAt', ${new Date(Date.now() - minutesAgo * 60_000).toISOString()}::text)`,
        })
        .where(and(eq(activityEvents.entityId, applicationId), eq(activityEvents.type, "application.rejected")));
    const portalNotices = async () =>
      (await db.select().from(candidatePortalNotifications).where(eq(candidatePortalNotifications.candidateId, candidateId))).filter(
        (row) => row.type === "interview_canceled",
      );

    it("leaves the interview standing and tells nobody", async () => {
      const id = await interview(new Date(Date.now() + 48 * HOUR));
      await rejectIn24Hours();
      await cancelInterviewsAfterRejectionNotice();
      expect((await read(id)).status).toBe("scheduled");
      expect(await emails(id)).toHaveLength(0);
      expect(await portalNotices()).toHaveLength(0);
    });

    it("cancels it and tells both sides once the rejection email was sent", async () => {
      const id = await interview(new Date(Date.now() + 48 * HOUR));
      await rejectIn24Hours();
      await setEmail({ status: "sent", sentAt: new Date() });
      await cancelInterviewsAfterRejectionNotice();
      expect((await read(id)).status).toBe("canceled");
      expect((await emails(id)).map((row) => row.kind).sort()).toEqual(["interview.canceled", "interview.interviewer"]);
      expect(await portalNotices()).toHaveLength(1);
      // Running again sends nothing else.
      await cancelInterviewsAfterRejectionNotice();
      expect(await emails(id)).toHaveLength(2);
    });

    it("gives the rejection email a few minutes to go out first", async () => {
      const id = await interview(new Date(Date.now() + 48 * HOUR));
      await rejectIn24Hours();
      await noticeWasDue(1);
      await cancelInterviewsAfterRejectionNotice();
      expect((await read(id)).status).toBe("scheduled");
      await noticeWasDue(10);
      await cancelInterviewsAfterRejectionNotice();
      expect((await read(id)).status).toBe("canceled");
    });

    it("cancels it when due even if the rejection email was cancelled", async () => {
      const id = await interview(new Date(Date.now() + 48 * HOUR));
      await rejectIn24Hours();
      await setEmail({ status: "cancelled", updatedAt: new Date(Date.now() - HOUR) });
      await cancelInterviewsAfterRejectionNotice();
      expect((await read(id)).status).toBe("scheduled");
      await noticeWasDue(10);
      await cancelInterviewsAfterRejectionNotice();
      expect((await read(id)).status).toBe("canceled");
    });

    it("cancels at once an interview that starts before the candidate would hear", async () => {
      const before = await interview(new Date(Date.now() + 12 * HOUR));
      const rightAfter = await interview(new Date(Date.now() + 24.5 * HOUR));
      const later = await interview(new Date(Date.now() + 48 * HOUR));
      await rejectIn24Hours();
      expect((await read(before)).status).toBe("canceled");
      expect((await read(rightAfter)).status).toBe("canceled");
      expect((await read(later)).status).toBe("scheduled");
    });

    it("keeps the interview when the rejection is undone", async () => {
      const id = await interview(new Date(Date.now() + 48 * HOUR));
      await rejectIn24Hours();
      await change({ kind: "reactivate", sendEmail: false });
      await noticeWasDue(10);
      await cancelInterviewsAfterRejectionNotice();
      expect((await read(id)).status).toBe("scheduled");
      expect(await emails(id)).toHaveLength(0);
    });

    it("refuses to edit it, which would email the candidate", async () => {
      const id = await interview(new Date(Date.now() + 48 * HOUR));
      await rejectIn24Hours();
      const ctx = { workspaceId: fx.workspaceId, actorUserId: null, via: "system" as const };
      await expect(
        updateInterview(ctx, id, { scheduledAt: new Date(Date.now() + 72 * HOUR) }),
      ).rejects.toMatchObject({ code: "application_closed" });
      expect(await emails(id)).toHaveLength(0);
    });

    it("leaves alone applications rejected before this existed", async () => {
      const id = await interview(new Date(Date.now() + 48 * HOUR));
      await db.update(applications).set({ status: "rejected" }).where(eq(applications.id, applicationId));
      await cancelInterviewsAfterRejectionNotice();
      expect((await read(id)).status).toBe("scheduled");
    });
  });
});
