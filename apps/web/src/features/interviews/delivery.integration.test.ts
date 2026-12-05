import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { db, interviewSyncs, interviews, type Interview } from "@harly/db";

import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const m = vi.hoisted(() => ({
  gcalConfig: vi.fn(),
  zoomToken: vi.fn(),
  outlookConfig: vi.fn(),
  jitsiConfig: vi.fn(),
  syncGCal: vi.fn(),
  updateGCal: vi.fn(),
  cancelGCal: vi.fn(),
  syncZoom: vi.fn(),
  replaceZoom: vi.fn(),
  cancelZoom: vi.fn(),
  calConfig: vi.fn(),
  cancelCal: vi.fn(),
  rescheduleCal: vi.fn(),
  queueEmail: vi.fn(),
  enqueue: vi.fn(),
  process: vi.fn(),
}));

vi.mock("@/lib/gcal/config", () => ({ getWorkspaceGCalConfig: m.gcalConfig }));
vi.mock("@/lib/zoom/config", () => ({ getZoomToken: m.zoomToken }));
vi.mock("@/lib/outlook/config", () => ({ getWorkspaceOutlookConfig: m.outlookConfig }));
vi.mock("@/lib/jitsi/config", () => ({ getWorkspaceJitsiConfig: m.jitsiConfig }));
vi.mock("@/lib/gcal/sync", () => ({
  syncInterviewToGCal: m.syncGCal,
  updateInterviewGCalEvent: m.updateGCal,
  cancelInterviewGCalEvent: m.cancelGCal,
}));
vi.mock("@/lib/zoom/sync", () => ({
  syncInterviewToZoom: m.syncZoom,
  replaceInterviewToZoom: m.replaceZoom,
  cancelInterviewZoomMeeting: m.cancelZoom,
}));
vi.mock("@/lib/outlook/teams-sync", () => ({
  syncInterviewToTeams: vi.fn(),
  replaceInterviewToTeams: vi.fn(),
  cancelInterviewTeamsMeeting: vi.fn(),
}));
vi.mock("@/lib/jitsi/sync", () => ({
  syncInterviewToJitsi: vi.fn(),
  cancelInterviewJitsiMeeting: vi.fn(),
}));
vi.mock("@/lib/cal/config", () => ({ getWorkspaceCalConfig: m.calConfig }));
vi.mock("@/lib/cal/client", () => ({
  cancelCalBooking: m.cancelCal,
  rescheduleCalBooking: m.rescheduleCal,
}));
vi.mock("@/lib/email/inbound-token", () => ({ getInboundReplyTo: vi.fn(async () => undefined) }));
vi.mock("@/lib/email/outbox-processor", () => ({
  enqueueEmailOutbox: m.enqueue,
  processEmailOutbox: m.process,
}));
vi.mock("./email-queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./email-queue")>()),
  queueInterviewEmail: m.queueEmail,
}));
vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});

import { EVERYTHING_CHANGED, type InterviewChange } from "./change";
import {
  candidateEmailKind,
  chooseVideoProvider,
  runInterviewEffects,
  type DeliveryInput,
} from "./delivery";
import { replaceInterviewParticipants } from "./participants";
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

describe("chooseVideoProvider", () => {
  const none = { zoom: false, teams: false, google: false, jitsi: false };

  it("keeps the recruiter's own link, whatever is connected", () => {
    expect(
      chooseVideoProvider({
        requested: "auto",
        hasExplicitLink: true,
        connections: { ...none, zoom: true },
      }),
    ).toEqual({ source: "external" });
  });

  it("asks for a link when external is chosen without one", () => {
    expect(
      chooseVideoProvider({ requested: "external", hasExplicitLink: false, connections: none }),
    ).toEqual({ source: "none", missing: "link" });
  });

  it("auto prefers Zoom, then Teams, then Google Meet, then Jitsi", () => {
    const pick = (connections: typeof none) =>
      chooseVideoProvider({ requested: "auto", hasExplicitLink: false, connections }).source;
    expect(pick({ zoom: true, teams: true, google: true, jitsi: true })).toBe("zoom");
    expect(pick({ ...none, teams: true, google: true, jitsi: true })).toBe("teams");
    expect(pick({ ...none, google: true, jitsi: true })).toBe("google_meet");
    expect(pick({ ...none, jitsi: true })).toBe("jitsi");
    expect(pick(none)).toBe("none");
  });

  it("an explicit provider that is not connected is reported, not replaced by another", () => {
    expect(
      chooseVideoProvider({
        requested: "zoom",
        hasExplicitLink: false,
        connections: { ...none, teams: true },
      }),
    ).toEqual({ source: "none", missing: "zoom" });
  });
});

describe("candidateEmailKind", () => {
  it("invites on creation and cancels on cancel", () => {
    expect(candidateEmailKind("scheduled", EVERYTHING_CHANGED, false)).toBe("interview.scheduled");
    expect(candidateEmailKind("canceled", EVERYTHING_CHANGED, false)).toBe("interview.canceled");
  });

  it("an internal edit says nothing; a changed time, place, format or link says rescheduled", () => {
    expect(candidateEmailKind("updated", { ...NOTHING, notes: true, title: true }, false)).toBeNull();
    expect(candidateEmailKind("updated", { ...NOTHING, people: true }, false)).toBeNull();
    expect(candidateEmailKind("updated", { ...NOTHING, time: true }, false)).toBe("interview.rescheduled");
    expect(candidateEmailKind("updated", { ...NOTHING, mode: true }, false)).toBe("interview.rescheduled");
    // The link changed on its own (a provider made a new one): the candidate must know.
    expect(candidateEmailKind("updated", { ...NOTHING, people: true }, true)).toBe("interview.rescheduled");
  });
});

describe.skipIf(!runPipelineIntegration)("runInterviewEffects (database)", () => {
  let fx: InterviewFixture;
  let lead: string;
  let panelist: string;

  async function seed(over: Partial<typeof interviews.$inferInsert> = {}): Promise<Interview> {
    const [row] = await db
      .insert(interviews)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: fx.applicationId,
        candidateId: fx.candidateId,
        jobId: fx.jobId,
        interviewerId: lead,
        type: "technical",
        mode: "video",
        scheduledAt: new Date(Date.now() + 7 * 86_400_000),
        durationMins: 60,
        notes: "INTERNAL: they are a flight risk",
        candidateMessage: "Bring a laptop",
        ...over,
      })
      .returning();
    await replaceInterviewParticipants(db, {
      workspaceId: fx.workspaceId,
      interviewId: row!.id,
      leadId: row!.interviewerId,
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
    notifyCandidate: true,
    ...over,
  });

  const interviewerEmails = () =>
    m.enqueue.mock.calls
      .filter(([, kind]) => kind === "interview.interviewer")
      .map(([, , payload]) => payload as Record<string, unknown>);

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
    await db.delete(interviews).where(eq(interviews.workspaceId, fx.workspaceId));
    m.gcalConfig.mockResolvedValue(null);
    m.zoomToken.mockResolvedValue(null);
    m.outlookConfig.mockResolvedValue(null);
    m.jitsiConfig.mockResolvedValue(null);
    m.calConfig.mockResolvedValue(null);
    m.queueEmail.mockResolvedValue({ status: "sent" });
    m.enqueue.mockResolvedValue("outbox-1");
    m.process.mockResolvedValue({ sent: 1, failed: 0 });
    m.syncGCal.mockImplementation(async (opts: { interviewId: string; mode?: string }) => {
      await db
        .update(interviews)
        .set({
          gcalEventId: "gcal-1",
          ...(opts.mode === "video" ? { meetLink: "https://meet.google.com/abc-defg-hij" } : {}),
        })
        .where(eq(interviews.id, opts.interviewId));
      return { ok: true, eventId: "gcal-1" };
    });
    m.updateGCal.mockResolvedValue(true);
    m.cancelGCal.mockResolvedValue(true);
    m.syncZoom.mockImplementation(async (opts: { interviewId: string }) => {
      await db
        .update(interviews)
        .set({ zoomMeetingId: "zoom-1", meetLink: "https://zoom.example.com/j/1" })
        .where(eq(interviews.id, opts.interviewId));
      return { meetingId: "zoom-1", joinUrl: "https://zoom.example.com/j/1" };
    });
    m.replaceZoom.mockImplementation(async (opts: { interviewId: string }) => {
      await db
        .update(interviews)
        .set({ zoomMeetingId: "zoom-2", meetLink: "https://zoom.example.com/j/2" })
        .where(eq(interviews.id, opts.interviewId));
      return { ok: true, meetingId: "zoom-2", joinUrl: "https://zoom.example.com/j/2" };
    });
    m.cancelZoom.mockResolvedValue(true);
    m.cancelCal.mockResolvedValue(true);
    m.rescheduleCal.mockResolvedValue({ uid: "cal-new" });
  });

  it("with Zoom and Google both connected: Zoom hosts the call and the Google event carries its link", async () => {
    m.zoomToken.mockResolvedValue({ accessToken: "t" });
    m.gcalConfig.mockResolvedValue({ calendarId: "primary" });
    const interview = await seed();

    const result = await runInterviewEffects(input(interview));

    expect(m.syncZoom).toHaveBeenCalledTimes(1);
    expect(m.syncGCal).toHaveBeenCalledTimes(1);
    expect(m.syncGCal.mock.calls[0]![0]).toMatchObject({
      location: "https://zoom.example.com/j/1",
      // The link is Zoom's: no second Meet.
      mode: undefined,
      description: "Bring a laptop",
    });
    expect(result.meetLink).toBe("https://zoom.example.com/j/1");
  });

  it("never puts the internal notes anywhere a candidate can read them", async () => {
    m.zoomToken.mockResolvedValue({ accessToken: "t" });
    m.gcalConfig.mockResolvedValue({ calendarId: "primary" });
    const interview = await seed();

    await runInterviewEffects(input(interview));

    const candidatePayload = m.queueEmail.mock.calls[0]![2] as Record<string, unknown>;
    expect(candidatePayload.candidateMessage).toBe("Bring a laptop");
    expect(JSON.stringify(candidatePayload)).not.toContain("flight risk");
    expect(JSON.stringify(m.syncGCal.mock.calls)).not.toContain("flight risk");
  });

  it("always emails the interviewer, with Zoom and without any calendar", async () => {
    m.zoomToken.mockResolvedValue({ accessToken: "t" });
    const interview = await seed();

    await runInterviewEffects(input(interview));

    const emails = interviewerEmails();
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({ action: "scheduled", interviewId: interview.id, location: "https://zoom.example.com/j/1" });
    // The interviewer may read the internal notes.
    expect(emails[0]!.notes).toContain("flight risk");
    expect(m.syncGCal).not.toHaveBeenCalled();
  });

  it("without Google connected, a phone interview creates no calendar call and no failed sync row", async () => {
    const interview = await seed({ mode: "phone" });

    await runInterviewEffects(input(interview));

    expect(m.syncGCal).not.toHaveBeenCalled();
    const rows = await db.select().from(interviewSyncs).where(eq(interviewSyncs.interviewId, interview.id));
    expect(rows).toHaveLength(0);
  });

  it("an internal edit touches no provider and sends no email", async () => {
    m.zoomToken.mockResolvedValue({ accessToken: "t" });
    m.gcalConfig.mockResolvedValue({ calendarId: "primary" });
    const interview = await seed({ zoomMeetingId: "zoom-1", meetLink: "https://zoom.example.com/j/1", gcalEventId: "gcal-1" });

    await runInterviewEffects(
      input(interview, {
        action: "updated",
        previous: interview,
        change: { ...NOTHING, notes: true },
      }),
    );

    expect(m.replaceZoom).not.toHaveBeenCalled();
    expect(m.syncZoom).not.toHaveBeenCalled();
    expect(m.queueEmail).not.toHaveBeenCalled();
    expect(interviewerEmails()).toHaveLength(0);
  });

  it("moving the time replaces the Zoom meeting, notifies the candidate and the interviewer, and the new link is what they get", async () => {
    m.zoomToken.mockResolvedValue({ accessToken: "t" });
    const previous = await seed({ zoomMeetingId: "zoom-1", meetLink: "https://zoom.example.com/j/1" });
    const moved = (await db
      .update(interviews)
      .set({ scheduledAt: new Date(Date.now() + 9 * 86_400_000) })
      .where(eq(interviews.id, previous.id))
      .returning())[0]!;

    const result = await runInterviewEffects(
      input(moved, { action: "updated", previous, change: { ...NOTHING, time: true } }),
    );

    expect(m.replaceZoom).toHaveBeenCalledTimes(1);
    expect(m.queueEmail.mock.calls[0]![1]).toBe("interview.rescheduled");
    expect((m.queueEmail.mock.calls[0]![2] as { location: string }).location).toBe("https://zoom.example.com/j/2");
    expect(result.linkChanged).toBe(true);
    expect(interviewerEmails()[0]).toMatchObject({ action: "rescheduled" });
  });

  it("phone to video with only Google connected attaches a Meet link to the existing event", async () => {
    m.gcalConfig.mockResolvedValue({ calendarId: "primary" });
    const previous = await seed({ mode: "phone", gcalEventId: "gcal-1" });
    const video = (await db
      .update(interviews)
      .set({ mode: "video" })
      .where(eq(interviews.id, previous.id))
      .returning())[0]!;

    await runInterviewEffects(
      input(video, { action: "updated", previous, change: { ...NOTHING, mode: true } }),
    );

    expect(m.updateGCal).toHaveBeenCalledTimes(1);
    expect(m.updateGCal.mock.calls[0]![0]).toMatchObject({ gcalEventId: "gcal-1", conferenceData: true });
    expect(m.syncGCal).not.toHaveBeenCalled();
  });

  it("not notifying the candidate still invites the interviewers", async () => {
    const interview = await seed();

    const result = await runInterviewEffects(input(interview, { notifyCandidate: false }));

    expect(m.queueEmail).not.toHaveBeenCalled();
    expect(result.emailStatus).toBe("skipped");
    expect(interviewerEmails()).toHaveLength(1);
  });

  it("an interviewer who was removed hears it was canceled; a new one is invited", async () => {
    const previous = await seed();
    await replaceInterviewParticipants(db, {
      workspaceId: fx.workspaceId,
      interviewId: previous.id,
      leadId: panelist,
      panelIds: [],
    });
    const next = (await db
      .update(interviews)
      .set({ interviewerId: panelist })
      .where(eq(interviews.id, previous.id))
      .returning())[0]!;

    await runInterviewEffects(
      input(next, {
        action: "updated",
        previous,
        previousPeople: [{ userId: lead, name: "Lead", email: "lead@example.test", role: "lead" }],
        change: { ...NOTHING, people: true },
      }),
    );

    const byAction = interviewerEmails().map((e) => e.action);
    expect(byAction).toEqual(expect.arrayContaining(["scheduled", "canceled"]));
    // A change of people alone is not something the candidate is told.
    expect(m.queueEmail).not.toHaveBeenCalled();
  });

  it("canceling cancels the meeting and the Google event, and tells the candidate and the interviewers", async () => {
    m.zoomToken.mockResolvedValue({ accessToken: "t" });
    m.gcalConfig.mockResolvedValue({ calendarId: "primary" });
    const previous = await seed({ zoomMeetingId: "zoom-1", meetLink: "https://zoom.example.com/j/1", gcalEventId: "gcal-1" });
    const canceled = (await db
      .update(interviews)
      .set({ status: "canceled" })
      .where(eq(interviews.id, previous.id))
      .returning())[0]!;

    await runInterviewEffects(
      input(canceled, { action: "canceled", previous, change: EVERYTHING_CHANGED }),
    );

    expect(m.cancelZoom).toHaveBeenCalledTimes(1);
    expect(m.cancelGCal).toHaveBeenCalledTimes(1);
    expect(m.queueEmail.mock.calls[0]![1]).toBe("interview.canceled");
    expect(interviewerEmails()[0]).toMatchObject({ action: "canceled" });
  });

  it("canceling in Harly cancels the Cal.com booking, but a cancellation that came from Cal.com is not echoed back", async () => {
    m.calConfig.mockResolvedValue({ apiKey: "k", baseUrl: "https://cal.example.com" });
    const previous = await seed({ calBookingUid: "cal-1", source: "cal.com" });
    const canceled = (await db
      .update(interviews)
      .set({ status: "canceled" })
      .where(eq(interviews.id, previous.id))
      .returning())[0]!;

    await runInterviewEffects(input(canceled, { action: "canceled", previous, change: EVERYTHING_CHANGED }));
    expect(m.cancelCal).toHaveBeenCalledWith(expect.anything(), "cal-1", expect.any(String));

    m.cancelCal.mockClear();
    await runInterviewEffects(
      input(canceled, { action: "canceled", previous, change: EVERYTHING_CHANGED, via: "cal.com" }),
    );
    expect(m.cancelCal).not.toHaveBeenCalled();
  });

  it("moving an interview in Harly moves the Cal.com booking and remembers its new uid", async () => {
    m.calConfig.mockResolvedValue({ apiKey: "k", baseUrl: "https://cal.example.com" });
    const previous = await seed({ calBookingUid: "cal-1", source: "cal.com", mode: "phone" });
    const moved = (await db
      .update(interviews)
      .set({ scheduledAt: new Date(Date.now() + 9 * 86_400_000) })
      .where(eq(interviews.id, previous.id))
      .returning())[0]!;

    await runInterviewEffects(
      input(moved, { action: "updated", previous, change: { ...NOTHING, time: true }, notifyCandidate: false }),
    );

    expect(m.rescheduleCal).toHaveBeenCalledTimes(1);
    const [stored] = await db
      .select({ uid: interviews.calBookingUid })
      .from(interviews)
      .where(eq(interviews.id, previous.id));
    expect(stored?.uid).toBe("cal-new");
  });

  it("a booking from Cal.com creates no meeting and no candidate email, and keeps the candidate off the Google event", async () => {
    m.zoomToken.mockResolvedValue({ accessToken: "t" });
    m.gcalConfig.mockResolvedValue({ calendarId: "primary" });
    const interview = await seed({ source: "cal.com", calBookingUid: "cal-9", location: null });

    await runInterviewEffects(input(interview, { externalBooking: true, via: "cal.com" }));

    expect(m.syncZoom).not.toHaveBeenCalled();
    expect(m.queueEmail).not.toHaveBeenCalled();
    const attendees = (m.syncGCal.mock.calls[0]![0] as { attendees?: string[] }).attendees ?? [];
    expect(attendees.every((email) => !email.includes("candidate-"))).toBe(true);
    expect(interviewerEmails()).toHaveLength(1);
  });
});
