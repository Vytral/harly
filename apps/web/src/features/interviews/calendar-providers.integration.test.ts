import { and, eq, like, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  activityEvents,
  candidates,
  db,
  emailOutbox,
  interviews,
  interviewSyncs,
  rateLimitBuckets,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "./test-fixture";
import { connectCalendars, fakeCalendars } from "@/test-support/fake-calendars";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/lib/email", async (importOriginal) => {
  const send = async () => ({ messageId: "<fixture@example.test>", from: "team@example.test", text: "" });
  return {
    ...(await importOriginal<typeof import("@/lib/email")>()),
    sendWorkspaceEmail: send,
    getWorkspaceEmailSender: async () => ({ send }),
  };
});
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));
const session = vi.hoisted(() => ({ workspaceId: "", userId: "" }));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: async () => ({
    organization: { id: session.workspaceId },
    user: { id: session.userId },
    role: "owner",
    roleKey: "owner",
  }),
  getWorkspaceContextOrNull: async () => null,
}));
vi.mock("@/features/workspaces/permissions-server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/workspaces/permissions-server")>()),
  requirePermission: vi.fn(async () => undefined),
}));

import { transitionApplications } from "@/features/applications/transitions";
import { cancelInterviewsAfterRejectionNotice } from "./closed-applications";
import { closeInterview, createInterview, updateInterview } from "./lifecycle";
import { retryInterviewSyncForWorkspace } from "./sync-retry";


const HOUR = 3_600_000;

describe.skipIf(!runPipelineIntegration).each(["google", "outlook"] as const)(
  "interview events in %s (database)",
  (provider) => {
    const fake = fakeCalendars();
    const events = provider === "google" ? fake.google : fake.outlook;
    const column = provider === "google" ? "gcalEventId" : "outlookEventId";
    const ledger = provider === "google" ? "google_calendar" : "outlook_calendar";
    let fx: InterviewFixture;
    let ana: string;

    const schedule = async (scheduledAt: Date, applicationId = fx.applicationId, candidateId = fx.candidateId) =>
      (
        await createInterview(
          { workspaceId: fx.workspaceId, actorUserId: fx.userId, via: "dashboard" },
          {
            applicationId,
            candidateId,
            interviewerId: ana,
            type: "technical",
            mode: "video",
            scheduledAt,
            durationMins: 60,
            // Their own link: no video provider takes part.
            location: "https://meet.example.test/room",
          },
        )
      ).interview;
    const stored = async (id: string) => (await db.select().from(interviews).where(eq(interviews.id, id)))[0]!;
    const syncs = async (id: string) => db.select().from(interviewSyncs).where(eq(interviewSyncs.interviewId, id));
    const soon = () => new Date(Math.ceil(Date.now() / HOUR) * HOUR + 72 * HOUR);
    beforeAll(async () => {
      fake.install();
      fx = await createInterviewFixture();
      session.workspaceId = fx.workspaceId;
      session.userId = fx.userId;
      ana = await fx.addMember();
    });
    beforeEach(async () => {
      fake.install();
      fake.reset();
      // Only ours: other suites share the table.
      await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.key, "calendar-backoff:%"));
      await db.delete(interviews).where(eq(interviews.workspaceId, fx.workspaceId));
      await connectCalendars(fx.workspaceId, {
        google: provider === "google",
        outlook: provider === "outlook",
        writeOutlook: provider === "outlook",
      });
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });
    afterAll(async () => {
      await fx.cleanup();
    });

    it("writes one event for an interview, moves it and removes it", async () => {
      const interview = await schedule(soon());
      const id = (await stored(interview.id))[column]!;
      expect([...events.keys()]).toEqual([id]);
      expect(await syncs(interview.id)).toMatchObject([{ provider: ledger, status: "synced" }]);

      const moved = new Date(soon().getTime() + 2 * HOUR);
      await updateInterview({ workspaceId: fx.workspaceId, actorUserId: fx.userId, via: "dashboard" }, interview.id, {
        scheduledAt: moved,
      });
      expect([...events.keys()]).toEqual([id]);
      expect(events.get(id)!.start).toEqual(moved);

      await closeInterview(
        { workspaceId: fx.workspaceId, actorUserId: fx.userId, via: "dashboard" },
        interview.id,
        "canceled",
      );
      expect(events.size).toBe(0);
      expect((await stored(interview.id))[column]).toBeNull();
    });

    it("retries a failed create into exactly one event, two workers at once", async () => {
      fake.state.fail = { status: 503 };
      const interview = await schedule(soon());
      expect((await stored(interview.id))[column]).toBeNull();
      const [row] = await syncs(interview.id);
      expect(row).toMatchObject({ provider: ledger, status: "failed" });
      fake.state.fail = null;
      // Only ours: other suites share the table.
      await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.key, "calendar-backoff:%"));
      await Promise.all(
        ["a", "b"].map((workerId) =>
          retryInterviewSyncForWorkspace({ workspaceId: fx.workspaceId, syncId: row!.id, workerId }),
        ),
      );
      expect(events.size).toBe(1);
      expect((await stored(interview.id))[column]).toBe([...events.keys()][0]);
      expect((await syncs(interview.id))[0]!.status).toBe("synced");
    });

    it("leaves no event behind when the answer to its create was lost", async () => {
      if (provider !== "outlook") return;
      fake.state.loseNextCreate = true;
      const interview = await schedule(soon());
      expect((await stored(interview.id)).outlookEventId).toBeNull();
      expect(fake.outlook.size).toBe(1);
      fake.state.failLookups = true;
      await closeInterview(
        { workspaceId: fx.workspaceId, actorUserId: fx.userId, via: "dashboard" },
        interview.id,
        "canceled",
      );
      const [row] = (await syncs(interview.id)).filter((sync) => sync.provider === "outlook_calendar");
      expect(row).toMatchObject({ operation: "cancel", status: "failed" });
      expect(fake.outlook.size).toBe(1);
      fake.state.failLookups = false;
      await retryInterviewSyncForWorkspace({ workspaceId: fx.workspaceId, syncId: row!.id });
      expect(fake.outlook.size).toBe(0);
    });

    const guestsSent = () =>
      fake.requests
        .filter((r) => r.method !== "GET" && /\/events/.test(r.path) && r.method !== "DELETE")
        .flatMap((r) => (r.body as { attendees?: unknown[] }).attendees ?? []);

    it("never adds a candidate Cal.com invited, at first, on a retry or on a change", async () => {
      const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.interview!.id });
      const candidate = (await db.select().from(candidates).where(eq(candidates.id, candidateId)))[0]!;
      const at = new Date(soon().getTime() + 96 * HOUR);
      fake.state.fail = { status: 503 };
      const { interview } = await createInterview(
        { workspaceId: fx.workspaceId, actorUserId: null, via: "cal.com" },
        { applicationId, candidateId, interviewerId: ana, type: "technical", mode: "video", scheduledAt: at, durationMins: 60, location: "https://cal.example.test/room" },
        { source: "cal.com", calBookingUid: `uid-${provider}`, externalBooking: true, notifyCandidate: false },
      );
      fake.state.fail = null;
      await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.key, "calendar-backoff:%"));
      fake.requests.length = 0;
      const [row] = await syncs(interview.id);
      await retryInterviewSyncForWorkspace({ workspaceId: fx.workspaceId, syncId: row!.id });
      await updateInterview({ workspaceId: fx.workspaceId, actorUserId: fx.userId, via: "dashboard" }, interview.id, {
        scheduledAt: new Date(at.getTime() + HOUR),
      });
      expect(guestsSent().length).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(guestsSent())).not.toContain(candidate.email);
    });

    it("clears the guests of an event that is left with none", async () => {
      const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.interview!.id });
      const at = new Date(soon().getTime() + 120 * HOUR);
      const interview = await schedule(at, applicationId, candidateId);
      await db.update(candidates).set({ email: "" }).where(eq(candidates.id, candidateId));
      await updateInterview({ workspaceId: fx.workspaceId, actorUserId: fx.userId, via: "dashboard" }, interview.id, {
        interviewerId: null,
        panelIds: [],
        scheduledAt: new Date(at.getTime() + HOUR),
      });
      const [event] = [...events.values()].slice(-1);
      expect((event!.body as { attendees: unknown[] }).attendees).toEqual([]);
    });

    it("keeps the event, as it is, while the candidate has not been told of a rejection", async () => {
      const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.interview!.id });
      const interview = await schedule(new Date(soon().getTime() + 48 * HOUR), applicationId, candidateId);
      const before = JSON.stringify([...events.values()]);
      const calls = fake.requests.length;
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor: allowAllActor(fx.userId),
        applicationIds: [applicationId],
        transition: {
          kind: "reject",
          rejection: { reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours: 24 },
        },
      });
      await cancelInterviewsAfterRejectionNotice(db, { workspaceId: fx.workspaceId });
      expect(JSON.stringify([...events.values()])).toBe(before);
      expect(fake.requests.slice(calls).filter((r) => r.method !== "GET" && !/freeBusy|getSchedule/.test(r.path))).toEqual([]);
      expect((await stored(interview.id)).status).toBe("scheduled");

      // Once the notice was due, it goes like any cancelled interview.
      await db
        .update(activityEvents)
        .set({
          metadata: sql`${activityEvents.metadata} || jsonb_build_object('candidateNoticeAt', ${new Date(Date.now() - HOUR).toISOString()}::text)`,
        })
        .where(and(eq(activityEvents.entityId, applicationId), eq(activityEvents.type, "application.rejected")));
      await db
        .update(emailOutbox)
        .set({ status: "sent" })
        .where(and(eq(emailOutbox.workspaceId, fx.workspaceId), eq(emailOutbox.kind, "pipeline.rejected")));
      await cancelInterviewsAfterRejectionNotice(db, { workspaceId: fx.workspaceId });
      expect(events.size).toBe(0);
      expect((await stored(interview.id)).status).toBe("canceled");
    });
  },
);
