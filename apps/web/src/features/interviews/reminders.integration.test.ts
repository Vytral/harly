import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import {
  db,
  interviewFeedbackRequests,
  interviews,
  notifications,
} from "@harly/db";

import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const m = vi.hoisted(() => ({ enqueue: vi.fn(), process: vi.fn() }));

vi.mock("@/lib/email/outbox-processor", () => ({
  enqueueEmailOutbox: m.enqueue,
  processEmailOutbox: m.process,
}));
vi.mock("@/lib/email/inbound-token", () => ({ getInboundReplyTo: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});

import {
  createDueFeedbackRequests,
  FEEDBACK_MAX_NUDGES,
  FEEDBACK_NUDGE_EVERY_HOURS,
} from "./feedback-requests";
import { chaseInterviewFeedback, sendInterviewReminders } from "./reminders";
import { replaceInterviewParticipants } from "./participants";
import { createInterviewFixture, type InterviewFixture } from "./test-fixture";

const HOUR = 3_600_000;

describe.skipIf(!runPipelineIntegration)("interview reminders and feedback chasing (database)", () => {
  let fx: InterviewFixture;
  let lead: string;
  let panelist: string;

  async function interview(over: Partial<typeof interviews.$inferInsert> = {}) {
    const [row] = await db
      .insert(interviews)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: fx.applicationId,
        candidateId: fx.candidateId,
        jobId: fx.jobId,
        interviewerId: lead,
        notes: "INTERNAL ONLY",
        candidateMessage: "Bring a laptop",
        scheduledAt: new Date(Date.now() + 12 * HOUR),
        ...over,
      })
      .returning();
    await replaceInterviewParticipants(db, {
      workspaceId: fx.workspaceId,
      interviewId: row!.id,
      leadId: lead,
      panelIds: [panelist],
    });
    return row!;
  }
  const kinds = () => m.enqueue.mock.calls.map(([, kind]) => kind as string);

  beforeAll(async () => {
    fx = await createInterviewFixture();
    lead = await fx.addMember();
    panelist = await fx.addMember();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    m.enqueue.mockResolvedValue("outbox-1");
    m.process.mockResolvedValue({ sent: 1, failed: 0 });
    await db.delete(interviews).where(eq(interviews.workspaceId, fx.workspaceId));
    await db.delete(notifications).where(eq(notifications.workspaceId, fx.workspaceId));
  });

  describe("sendInterviewReminders", () => {
    it("reminds the candidate and each interviewer once, about a day ahead", async () => {
      const row = await interview();

      expect(await sendInterviewReminders()).toBe(1);

      expect(kinds().filter((k) => k === "interview.reminder")).toHaveLength(1);
      expect(kinds().filter((k) => k === "interview.interviewer")).toHaveLength(2);
      const candidatePayload = m.enqueue.mock.calls.find(([, kind]) => kind === "interview.reminder")![2];
      expect(candidatePayload.candidateMessage).toBe("Bring a laptop");
      expect(JSON.stringify(candidatePayload)).not.toContain("INTERNAL ONLY");
      const [stored] = await db.select().from(interviews).where(eq(interviews.id, row.id));
      expect(stored!.reminderSentAt).toBeInstanceOf(Date);
      // A reminder is not an edit: the revision must not move.
      expect(stored!.updatedAt.getTime()).toBe(row.updatedAt.getTime());

      m.enqueue.mockClear();
      expect(await sendInterviewReminders()).toBe(0);
      expect(m.enqueue).not.toHaveBeenCalled();
    });

    it("leaves alone interviews that are too far, too close, canceled or in the past", async () => {
      await interview({ scheduledAt: new Date(Date.now() + 40 * HOUR) });
      await interview({ scheduledAt: new Date(Date.now() + 10 * 60_000) });
      await interview({ status: "canceled" });
      await interview({ scheduledAt: new Date(Date.now() - HOUR) });
      expect(await sendInterviewReminders()).toBe(0);
    });

    it("two overlapping runs send one reminder", async () => {
      await interview();
      const [a, b] = await Promise.all([sendInterviewReminders(), sendInterviewReminders()]);
      expect(a + b).toBe(1);
      expect(kinds().filter((k) => k === "interview.reminder")).toHaveLength(1);
    });
  });

  describe("chaseInterviewFeedback", () => {
    const endedAgo = (hours: number) => new Date(Date.now() - hours * HOUR - 60 * 60_000);

    it("asks the lead and the panel for feedback once an interview has ended, even before it is closed", async () => {
      const row = await interview({ scheduledAt: endedAgo(2) });

      const { feedbackRequests } = await chaseInterviewFeedback();

      expect(feedbackRequests).toBe(2);
      const requests = await db
        .select()
        .from(interviewFeedbackRequests)
        .where(eq(interviewFeedbackRequests.interviewId, row.id));
      expect(requests.map((r) => r.userId).sort()).toEqual([lead, panelist].sort());
      // Due 48 hours after the interview ended.
      const endedAt = row.scheduledAt.getTime() + row.durationMins * 60_000;
      expect(requests[0]!.dueAt.getTime()).toBe(endedAt + 48 * HOUR);
      // Not overdue yet: nobody is nudged.
      expect(m.enqueue).not.toHaveBeenCalled();
      expect((await chaseInterviewFeedback()).feedbackRequests).toBe(0);
    });

    it("does not ask for feedback on an interview that is still running or was canceled", async () => {
      await interview({ scheduledAt: new Date(Date.now() - 20 * 60_000) });
      await interview({ scheduledAt: endedAgo(5), status: "canceled" });
      expect((await chaseInterviewFeedback()).feedbackRequests).toBe(0);
    });

    it("nudges whoever is overdue, in the app and by email, then waits a day", async () => {
      const row = await interview({ scheduledAt: endedAgo(60) });
      // The requests are created already overdue (the interview ended 60h ago,
      // feedback was due after 48h), so the same run nudges.
      const nudgedAt = new Date();
      const first = await chaseInterviewFeedback(nudgedAt);
      expect(first.nudged).toBe(2);
      const inApp = await db
        .select({ userId: notifications.userId, type: notifications.type, href: notifications.href })
        .from(notifications)
        .where(eq(notifications.workspaceId, fx.workspaceId));
      expect(inApp.map((n) => n.userId).sort()).toEqual([lead, panelist].sort());
      expect(inApp.every((n) => n.type === "interview.feedback_due")).toBe(true);
      expect(kinds().filter((k) => k === "interview.interviewer")).toHaveLength(2);

      // Not again on the next run.
      const again = await chaseInterviewFeedback(new Date(nudgedAt.getTime() + HOUR));
      expect(again.nudged).toBe(0);
      // A day later, once more.
      const later = await chaseInterviewFeedback(
        new Date(nudgedAt.getTime() + (FEEDBACK_NUDGE_EVERY_HOURS + 1) * HOUR),
      );
      expect(later.nudged).toBe(2);
      expect(row.id).toBeTruthy();
    });

    it("stops nudging after the maximum, and never nudges someone who gave feedback", async () => {
      const row = await interview({ scheduledAt: endedAgo(60) });
      // Create the requests only; then one of the two interviewers gives feedback.
      await createDueFeedbackRequests();
      await db
        .update(interviewFeedbackRequests)
        .set({ status: "submitted" })
        .where(
          and(eq(interviewFeedbackRequests.interviewId, row.id), eq(interviewFeedbackRequests.userId, panelist)),
        );

      let total = 0;
      for (let round = 0; round < FEEDBACK_MAX_NUDGES + 2; round += 1) {
        const at = new Date(Date.now() + round * (FEEDBACK_NUDGE_EVERY_HOURS + 1) * HOUR);
        total += (await chaseInterviewFeedback(at)).nudged;
      }
      // Only the lead, and only up to the cap.
      expect(total).toBe(FEEDBACK_MAX_NUDGES);
    });
  });
});
