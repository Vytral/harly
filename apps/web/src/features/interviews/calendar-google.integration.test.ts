import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { candidates, db, interviewSyncs, interviews, user, type Interview } from "@harly/db";

import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

/** What Google is asked for, mocked only at its HTTP client. */

const m = vi.hoisted(() => ({
  gcalConfig: vi.fn(),
  recordFailure: vi.fn(async () => false),
  createEvent: vi.fn(),
  getEvent: vi.fn(),
  updateEvent: vi.fn(),
  deleteEvent: vi.fn(),
}));

vi.mock("@/lib/gcal/config", () => ({
  getWorkspaceGCalConfig: m.gcalConfig,
  recordGCalCallFailure: m.recordFailure,
}));
vi.mock("@/lib/gcal/client", () => ({
  createEvent: m.createEvent,
  getEvent: m.getEvent,
  updateEvent: m.updateEvent,
  deleteEvent: m.deleteEvent,
  getFreeBusy: vi.fn(),
}));
vi.mock("@/lib/zoom/config", () => ({ getZoomToken: vi.fn(async () => null) }));
vi.mock("@/lib/outlook/config", () => ({ getWorkspaceOutlookConfig: vi.fn(async () => null) }));
vi.mock("@/lib/jitsi/config", () => ({ getWorkspaceJitsiConfig: vi.fn(async () => null) }));
vi.mock("@/lib/cal/config", () => ({ getWorkspaceCalConfig: vi.fn(async () => null) }));
vi.mock("@/lib/email/inbound-token", () => ({ getInboundReplyTo: vi.fn(async () => undefined) }));
vi.mock("@/lib/email/outbox-processor", () => ({
  enqueueEmailOutbox: vi.fn(),
  processEmailOutbox: vi.fn(),
}));
vi.mock("./email-queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./email-queue")>()),
  queueInterviewEmail: vi.fn(),
}));
vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});

import { gcalEventIdForInterview } from "@/lib/gcal/sync";

import { EVERYTHING_CHANGED, type InterviewChange } from "./change";
import { runInterviewEffects, type DeliveryInput } from "./delivery";
import { replaceInterviewParticipants } from "./participants";
import { retryInterviewSyncForWorkspace } from "./sync-retry";
import { createInterviewFixture, type InterviewFixture } from "./test-fixture";

const NOTHING: InterviewChange = {
  time: false,
  mode: false,
  location: false,
  people: false,
  title: false,
  type: false,
  notes: false,
  candidateMessage: false,
};

describe.skipIf(!runPipelineIntegration)("Google Calendar events of an interview (database)", () => {
  let fx: InterviewFixture;
  let lead: string;
  const config = { calendarId: "primary", oauth2Client: { fixture: true } };
  const start = new Date("2031-03-04T10:00:00.000Z");

  async function seed(over: Partial<typeof interviews.$inferInsert> = {}): Promise<Interview> {
    const [row] = await db
      .insert(interviews)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: fx.applicationId,
        candidateId: fx.candidateId,
        jobId: fx.jobId,
        interviewerId: lead,
        title: "Technical round",
        type: "technical",
        mode: "video",
        scheduledAt: start,
        durationMins: 60,
        notes: "INTERNAL",
        candidateMessage: "Bring a laptop",
        ...over,
      })
      .returning();
    await replaceInterviewParticipants(db, {
      workspaceId: fx.workspaceId,
      interviewId: row!.id,
      leadId: lead,
      panelIds: [],
    });
    return row!;
  }
  const input = (interview: Interview, over: Partial<DeliveryInput> = {}): DeliveryInput => ({
    workspaceId: fx.workspaceId,
    actorUserId: fx.userId,
    interview,
    action: "scheduled",
    change: EVERYTHING_CHANGED,
    notifyCandidate: false,
    ...over,
  });
  const stored = async (id: string) =>
    (await db.select().from(interviews).where(eq(interviews.id, id)))[0]!;
  /** The candidate and the interviewer. */
  const emails = async () => {
    const [candidate] = await db.select().from(candidates).where(eq(candidates.id, fx.candidateId));
    const [interviewer] = await db.select().from(user).where(eq(user.id, lead));
    return [candidate!.email, interviewer!.email].sort();
  };

  beforeAll(async () => {
    fx = await createInterviewFixture();
    lead = await fx.addMember();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    await db.delete(interviews).where(eq(interviews.workspaceId, fx.workspaceId));
    m.gcalConfig.mockResolvedValue(config);
    m.createEvent.mockImplementation(async (_client, _calendar, event) => ({
      id: event.id,
      hangoutLink: "https://meet.google.com/fixture",
    }));
    m.updateEvent.mockImplementation(async (_client, _calendar, id) => ({
      id,
      hangoutLink: "https://meet.google.com/added",
    }));
    m.deleteEvent.mockResolvedValue(undefined);
  });

  it("creates the event under its deterministic id and keeps the id and the Meet link", async () => {
    const interview = await seed();
    const result = await runInterviewEffects(input(interview));

    expect(m.createEvent).toHaveBeenCalledTimes(1);
    const [client, calendar, event] = m.createEvent.mock.calls[0]!;
    expect([client, calendar]).toEqual([config.oauth2Client, "primary"]);
    expect({ ...event, attendees: [...event.attendees].sort() }).toEqual({
      id: gcalEventIdForInterview(interview.id),
      summary: "Technical round",
      description: "Bring a laptop",
      start,
      durationMins: 60,
      attendees: await emails(),
      location: undefined,
      conferenceData: true,
      timeZone: expect.any(String),
    });
    const row = await stored(interview.id);
    expect(row.gcalEventId).toBe(gcalEventIdForInterview(interview.id));
    expect(row.meetLink).toBe("https://meet.google.com/fixture");
    expect(result.warnings).toEqual([]);
  });

  it("re-reads the event after a create conflict instead of inviting twice", async () => {
    const interview = await seed();
    const id = gcalEventIdForInterview(interview.id);
    m.createEvent.mockRejectedValue(new Error("Google Calendar API 409: exists"));
    m.getEvent.mockResolvedValue({ id, hangoutLink: "https://meet.google.com/recovered" });

    await runInterviewEffects(input(interview));

    expect(m.getEvent).toHaveBeenCalledWith(config.oauth2Client, "primary", id);
    expect((await stored(interview.id)).gcalEventId).toBe(id);
  });

  it("moves the same event when the time changes", async () => {
    const previous = await seed({ gcalEventId: "evt-1", meetLink: "https://meet.google.com/old" });
    const [moved] = await db
      .update(interviews)
      .set({ scheduledAt: new Date("2031-03-05T11:00:00.000Z") })
      .where(eq(interviews.id, previous.id))
      .returning();

    await runInterviewEffects(
      input(moved!, { action: "updated", previous, change: { ...NOTHING, time: true } }),
    );

    expect(m.createEvent).not.toHaveBeenCalled();
    const [, , eventId, updates] = m.updateEvent.mock.calls[0]!;
    expect(eventId).toBe("evt-1");
    expect({ ...updates, attendees: [...updates.attendees].sort() }).toEqual({
      summary: "Technical round",
      description: "Bring a laptop",
      conferenceData: false,
      start: moved!.scheduledAt,
      durationMins: 60,
      attendees: await emails(),
      location: "https://meet.google.com/old",
      status: undefined,
      timeZone: expect.any(String),
    });
  });

  it("asks Google for a Meet link when a phone interview becomes a video one", async () => {
    const previous = await seed({ mode: "phone", gcalEventId: "evt-1" });
    const [row] = await db
      .update(interviews)
      .set({ mode: "video" })
      .where(eq(interviews.id, previous.id))
      .returning();

    await runInterviewEffects(
      input(row!, { action: "updated", previous, change: { ...NOTHING, mode: true }, meetingProvider: "google_meet" }),
    );

    expect(m.updateEvent.mock.calls[0]![3]).toMatchObject({ conferenceData: true });
    expect((await stored(previous.id)).meetLink).toBe("https://meet.google.com/added");
  });

  it("deletes the event on cancel and forgets its id", async () => {
    const interview = await seed({ gcalEventId: "evt-1", status: "canceled" });

    await runInterviewEffects(input(interview, { action: "canceled", previous: interview }));

    expect(m.deleteEvent).toHaveBeenCalledWith(config.oauth2Client, "primary", "evt-1");
    expect((await stored(interview.id)).gcalEventId).toBeNull();
  });

  it("warns, and keeps the interview, when Google refuses", async () => {
    m.createEvent.mockRejectedValue(new Error("Google Calendar API 500: down"));
    const failed = await runInterviewEffects(input(await seed()));
    expect(failed.warnings).toHaveLength(1);

    m.recordFailure.mockResolvedValueOnce(true);
    const revoked = await runInterviewEffects(input(await seed()));
    expect(revoked.warnings).toHaveLength(1);
    expect(revoked.warnings[0]).not.toBe(failed.warnings[0]);

    m.updateEvent.mockRejectedValue(new Error("Google Calendar API 500: down"));
    const previous = await seed({ gcalEventId: "evt-1" });
    const update = await runInterviewEffects(
      input(previous, { action: "updated", previous, change: { ...NOTHING, time: true } }),
    );
    expect(update.warnings).toHaveLength(1);
  });

  it("retries a cancel under the deterministic id when none was stored", async () => {
    const interview = await seed({ status: "canceled" });
    const [sync] = await db
      .insert(interviewSyncs)
      .values({
        workspaceId: fx.workspaceId,
        interviewId: interview.id,
        provider: "google_calendar",
        operation: "cancel",
        status: "failed",
        attempts: 1,
        providerResourceId: "evt-9",
      })
      .returning();

    const result = await retryInterviewSyncForWorkspace({ workspaceId: fx.workspaceId, syncId: sync!.id });

    expect(result.success).toBe(true);
    expect(m.deleteEvent).toHaveBeenCalledWith(config.oauth2Client, "primary", "evt-9");
  });
});
