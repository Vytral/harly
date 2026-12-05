import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import {
  activityEvents,
  applications,
  candidatePortalNotifications,
  db,
  interviewFeedbackRequests,
  interviewParticipants,
  interviews,
} from "@harly/db";

import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const effects = vi.hoisted(() => ({ run: vi.fn() }));

vi.mock("./delivery", () => ({ runInterviewEffects: effects.run }));
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn() }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(),
}));
vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});

import { closeInterview, createInterview, updateInterview } from "./lifecycle";
import { createInterviewFixture, type InterviewFixture } from "./test-fixture";

const FUTURE = new Date(Date.now() + 7 * 86_400_000);
const at = (hours: number) => new Date(FUTURE.getTime() + hours * 3_600_000);

describe.skipIf(!runPipelineIntegration)("interviews service (database)", () => {
  let fx: InterviewFixture;
  let lead: string;
  let panelist: string;
  let observer: string;

  const ctx = () => ({ workspaceId: fx.workspaceId, actorUserId: fx.userId, via: "dashboard" as const });
  const values = (over: Partial<Parameters<typeof createInterview>[1]> = {}) => ({
    applicationId: fx.applicationId,
    candidateId: fx.candidateId,
    type: "technical" as const,
    mode: "video" as const,
    scheduledAt: at(0),
    durationMins: 60,
    ...over,
  });

  beforeAll(async () => {
    fx = await createInterviewFixture();
    lead = await fx.addMember();
    panelist = await fx.addMember();
    observer = await fx.addMember();
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  beforeEach(async () => {
    effects.run.mockReset();
    effects.run.mockImplementation(async ({ interview }) => ({
      warnings: [],
      meetLink: interview.meetLink,
      linkChanged: false,
    }));
    await db.delete(interviews).where(eq(interviews.workspaceId, fx.workspaceId));
    await db
      .delete(candidatePortalNotifications)
      .where(eq(candidatePortalNotifications.workspaceId, fx.workspaceId));
    await db
      .update(applications)
      .set({ status: "active" })
      .where(eq(applications.id, fx.applicationId));
  });

  describe("createInterview", () => {
    it("saves the interview with its panel, the activity entry and the portal notification, then runs the effects", async () => {
      const result = await createInterview(
        ctx(),
        values({ interviewerId: lead, panelIds: [panelist], notes: "Ask about Go", candidateMessage: "Bring a laptop" }),
      );

      expect(result.applied).toBe(true);
      expect(result.interview).toMatchObject({
        status: "scheduled",
        interviewerId: lead,
        notes: "Ask about Go",
        candidateMessage: "Bring a laptop",
      });
      const people = await db
        .select({ userId: interviewParticipants.userId, role: interviewParticipants.role })
        .from(interviewParticipants)
        .where(eq(interviewParticipants.interviewId, result.interview.id));
      expect(people).toEqual(
        expect.arrayContaining([
          { userId: lead, role: "lead" },
          { userId: panelist, role: "interviewer" },
        ]),
      );
      const activity = await db
        .select({ type: activityEvents.type })
        .from(activityEvents)
        .where(eq(activityEvents.entityId, fx.applicationId));
      expect(activity.map((a) => a.type)).toContain("interview.scheduled");
      const portal = await db
        .select({ type: candidatePortalNotifications.type, body: candidatePortalNotifications.body })
        .from(candidatePortalNotifications)
        .where(eq(candidatePortalNotifications.candidateId, fx.candidateId));
      expect(portal).toHaveLength(1);
      // A readable date, not a raw ISO string.
      expect(portal[0]!.body).not.toMatch(/T\d\d:\d\d:\d\d/);
      expect(effects.run).toHaveBeenCalledWith(
        expect.objectContaining({ action: "scheduled", notifyCandidate: true }),
      );
    });

    it.each(["rejected", "hired", "withdrawn"] as const)(
      "refuses to schedule on a %s application",
      async (status) => {
        await db.update(applications).set({ status }).where(eq(applications.id, fx.applicationId));
        await expect(createInterview(ctx(), values())).rejects.toMatchObject({
          code: "application_closed",
        });
        expect(effects.run).not.toHaveBeenCalled();
      },
    );

    it("refuses a time in the past, but lets a booking made elsewhere through", async () => {
      const past = new Date(Date.now() - 3_600_000);
      await expect(createInterview(ctx(), values({ scheduledAt: past }))).rejects.toMatchObject({
        code: "time_in_past",
      });
      const booked = await createInterview(ctx(), values({ scheduledAt: past }), { allowPast: true });
      expect(booked.applied).toBe(true);
    });

    it("refuses an interviewer who is not an active member", async () => {
      const suspended = await fx.addMember({ status: "suspended" });
      await expect(createInterview(ctx(), values({ interviewerId: suspended }))).rejects.toMatchObject({
        code: "interviewer_not_a_member",
      });
    });

    it("refuses when any panelist already has an overlapping interview", async () => {
      await createInterview(ctx(), values({ interviewerId: panelist, scheduledAt: at(0) }));
      await expect(
        createInterview(ctx(), values({ interviewerId: lead, panelIds: [panelist], scheduledAt: at(0.5) })),
      ).rejects.toMatchObject({ code: "interviewer_conflict" });
    });

    it("lets back-to-back interviews through", async () => {
      await createInterview(ctx(), values({ interviewerId: lead, scheduledAt: at(0), durationMins: 60 }));
      await expect(
        createInterview(ctx(), values({ interviewerId: lead, scheduledAt: at(1) })),
      ).resolves.toMatchObject({ applied: true });
    });

    it("flags a candidate double booking without refusing it", async () => {
      await createInterview(ctx(), values({ scheduledAt: at(0) }));
      const second = await createInterview(ctx(), values({ scheduledAt: at(0.5) }));
      expect(second.candidateOverlap).toBe(true);
      expect(second.applied).toBe(true);
    });

    it("returns the same interview for a retried workflow effect and does not run the effects twice", async () => {
      const first = await createInterview(ctx(), values(), { workflowEffectId: "effect-1" });
      const second = await createInterview(ctx(), values(), { workflowEffectId: "effect-1" });
      expect(second.interview.id).toBe(first.interview.id);
      expect(second.applied).toBe(false);
      expect(effects.run).toHaveBeenCalledTimes(1);
    });

    it("returns the same interview for a redelivered Cal.com booking", async () => {
      const first = await createInterview(ctx(), values(), { source: "cal.com", calBookingUid: "cal-1", externalBooking: true });
      const second = await createInterview(ctx(), values(), { source: "cal.com", calBookingUid: "cal-1", externalBooking: true });
      expect(second.interview.id).toBe(first.interview.id);
      expect(second.applied).toBe(false);
    });
  });

  describe("updateInterview", () => {
    it("does nothing when nothing changed", async () => {
      const { interview } = await createInterview(ctx(), values({ interviewerId: lead }));
      effects.run.mockClear();

      const result = await updateInterview(ctx(), interview.id, {
        scheduledAt: new Date(interview.scheduledAt),
        durationMins: interview.durationMins,
        mode: interview.mode,
        interviewerId: lead,
      });

      expect(result.applied).toBe(false);
      expect(effects.run).not.toHaveBeenCalled();
    });

    it("saves the change before the providers run", async () => {
      const { interview } = await createInterview(ctx(), values({ interviewerId: lead }));
      let seenInDatabase: Date | undefined;
      effects.run.mockImplementationOnce(async ({ interview: row }) => {
        const [stored] = await db
          .select({ scheduledAt: interviews.scheduledAt })
          .from(interviews)
          .where(eq(interviews.id, row.id));
        seenInDatabase = stored?.scheduledAt;
        return { warnings: [], meetLink: row.meetLink, linkChanged: false };
      });

      await updateInterview(ctx(), interview.id, { scheduledAt: at(5) });

      expect(seenInDatabase?.getTime()).toBe(at(5).getTime());
    });

    it("reports which fields changed, so an internal edit does not read as a reschedule", async () => {
      const { interview } = await createInterview(ctx(), values({ interviewerId: lead }));
      effects.run.mockClear();

      const result = await updateInterview(ctx(), interview.id, { notes: "New prep", title: "Deep dive" });

      expect(result.change).toMatchObject({ notes: true, title: true, time: false, mode: false, location: false });
      expect(effects.run).toHaveBeenCalledWith(
        expect.objectContaining({ action: "updated", change: expect.objectContaining({ time: false }) }),
      );
      const rescheduled = await db
        .select({ id: candidatePortalNotifications.id })
        .from(candidatePortalNotifications)
        .where(
          and(
            eq(candidatePortalNotifications.candidateId, fx.candidateId),
            eq(candidatePortalNotifications.type, "interview_rescheduled"),
          ),
        );
      expect(rescheduled).toHaveLength(0);
    });

    it("keeps the duration when only the time moves, and gives the moved interview a fresh reminder", async () => {
      const { interview } = await createInterview(ctx(), values({ durationMins: 90, interviewerId: lead }));
      await db.update(interviews).set({ reminderSentAt: new Date() }).where(eq(interviews.id, interview.id));

      const { interview: moved } = await updateInterview(ctx(), interview.id, { scheduledAt: at(48) });

      expect(moved.durationMins).toBe(90);
      expect(moved.reminderSentAt).toBeNull();
    });

    it("refuses a move that clashes with the panel", async () => {
      await createInterview(ctx(), values({ interviewerId: panelist, scheduledAt: at(10) }));
      const { interview } = await createInterview(
        ctx(),
        values({ interviewerId: lead, panelIds: [panelist], scheduledAt: at(2) }),
      );
      await expect(updateInterview(ctx(), interview.id, { scheduledAt: at(10) })).rejects.toMatchObject({
        code: "interviewer_conflict",
      });
    });

    it("refuses to edit an interview that is no longer scheduled", async () => {
      const { interview } = await createInterview(ctx(), values());
      await closeInterview(ctx(), interview.id, "canceled");
      await expect(updateInterview(ctx(), interview.id, { notes: "x" })).rejects.toMatchObject({
        code: "not_scheduled",
      });
    });

    it("clears the stored link when a pasted meeting URL is removed", async () => {
      const { interview } = await createInterview(ctx(), values({ location: "https://meet.example.com/abc" }));
      expect(interview.meetLink).toBe("https://meet.example.com/abc");
      const { interview: edited } = await updateInterview(ctx(), interview.id, { location: null });
      expect(edited.meetLink).toBeNull();
    });
  });

  describe("closeInterview", () => {
    it("completing asks the lead and the panel for feedback, not observers", async () => {
      const { interview } = await createInterview(ctx(), values({ interviewerId: lead, panelIds: [panelist] }));
      await db
        .insert(interviewParticipants)
        .values({ workspaceId: fx.workspaceId, interviewId: interview.id, userId: observer, role: "observer" });

      await closeInterview(ctx(), interview.id, "completed");

      const requests = await db
        .select({ userId: interviewFeedbackRequests.userId, status: interviewFeedbackRequests.status })
        .from(interviewFeedbackRequests)
        .where(eq(interviewFeedbackRequests.interviewId, interview.id));
      expect(requests.map((r) => r.userId).sort()).toEqual([lead, panelist].sort());
      expect(requests.every((r) => r.status === "pending")).toBe(true);
    });

    it("a no-show asks for no feedback", async () => {
      const { interview } = await createInterview(ctx(), values({ interviewerId: lead }));
      const result = await closeInterview(ctx(), interview.id, "no_show");
      expect(result.interview.status).toBe("no_show");
      const requests = await db
        .select({ id: interviewFeedbackRequests.id })
        .from(interviewFeedbackRequests)
        .where(eq(interviewFeedbackRequests.interviewId, interview.id));
      expect(requests).toHaveLength(0);
      expect(effects.run).toHaveBeenCalledTimes(1); // only the creation
    });

    it("canceling runs the cancellation effects once and tells the candidate in the portal", async () => {
      const { interview } = await createInterview(ctx(), values({ interviewerId: lead }));
      effects.run.mockClear();
      await closeInterview(ctx(), interview.id, "canceled");
      expect(effects.run).toHaveBeenCalledWith(
        expect.objectContaining({ action: "canceled", previous: expect.objectContaining({ id: interview.id }) }),
      );
      const portal = await db
        .select({ type: candidatePortalNotifications.type })
        .from(candidatePortalNotifications)
        .where(eq(candidatePortalNotifications.candidateId, fx.candidateId));
      expect(portal.map((p) => p.type)).toContain("interview_canceled");
    });

    it("closing twice with the same status changes nothing; a different status is refused", async () => {
      const { interview } = await createInterview(ctx(), values());
      await closeInterview(ctx(), interview.id, "completed");
      await expect(closeInterview(ctx(), interview.id, "completed")).resolves.toMatchObject({ applied: false });
      await expect(closeInterview(ctx(), interview.id, "canceled")).rejects.toMatchObject({
        code: "not_scheduled",
      });
    });

    it("canceling waives feedback that was already requested", async () => {
      const { interview } = await createInterview(ctx(), values({ interviewerId: lead }));
      await db.insert(interviewFeedbackRequests).values({
        workspaceId: fx.workspaceId,
        interviewId: interview.id,
        userId: lead,
        dueAt: new Date(),
      });
      await closeInterview(ctx(), interview.id, "canceled");
      const [request] = await db
        .select({ status: interviewFeedbackRequests.status })
        .from(interviewFeedbackRequests)
        .where(eq(interviewFeedbackRequests.interviewId, interview.id));
      expect(request?.status).toBe("waived");
    });
  });
});
