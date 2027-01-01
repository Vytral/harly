import { eq, like } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  db,
  interviews,
  interviewSyncs,
  workspaceSettings,
  rateLimitBuckets,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { connectCalendars, fakeCalendars } from "@/test-support/fake-calendars";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const logged = vi.hoisted(() => [] as unknown[]);

vi.mock("@/lib/logger", () => {
  const write = (...args: unknown[]) => void logged.push(args);
  const logger = { error: write, warn: write, info: write, debug: write, child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

import { calendarCapabilities, calendarTarget, cancelCalendarEvent, upsertCalendarEvent } from "./port";

const HOUR = 3_600_000;

describe.skipIf(!runPipelineIntegration).each(["google", "outlook"] as const)(
  "calendar port with %s",
  (provider) => {
    const fake = fakeCalendars();
    const events = provider === "google" ? fake.google : fake.outlook;
    const ref = provider === "google" ? "google_calendar" : "outlook_calendar";
    let fx: InterviewFixture;
    let other: InterviewFixture;

    const start = new Date(Math.ceil(Date.now() / HOUR) * HOUR + 72 * HOUR);
    const at = (hours: number) => new Date(start.getTime() + hours * HOUR);
    const connect = () =>
      connectCalendars(fx.workspaceId, {
        google: provider === "google",
        outlook: provider === "outlook",
        writeOutlook: provider === "outlook",
      });

    const interview = async () =>
      (
        await db
          .insert(interviews)
          .values({
            workspaceId: fx.workspaceId,
            applicationId: fx.applicationId,
            candidateId: fx.candidateId,
            jobId: fx.jobId,
            scheduledAt: start,
            durationMins: 60,
          })
          .returning()
      )[0]!;
    const stored = async (id: string) => (await db.select().from(interviews).where(eq(interviews.id, id)))[0]!;
    const upsert = async (id: string, over: { start?: Date } = {}) => {
      const row = await stored(id);
      const target = await calendarTarget(fx.workspaceId, row);
      return upsertCalendarEvent({
        workspaceId: fx.workspaceId,
        interviewId: id,
        ref: target?.ref ?? undefined,
        title: "Technical interview",
        description: "Bring a laptop",
        start: over.start ?? row.scheduledAt,
        durationMins: 60,
        timeZone: "Europe/Madrid",
        attendees: ["someone@example.test"],
        location: "https://meet.example.test/room",
      });
    };
    const cancel = (id: string, eventId: string) =>
      cancelCalendarEvent({ workspaceId: fx.workspaceId, interviewId: id, ref: { provider: ref, eventId } });

    beforeAll(async () => {
      fake.install();
      fx = await createInterviewFixture();
      other = await createInterviewFixture();
    });
    beforeEach(async () => {
      fake.install();
      fake.reset();
      logged.length = 0;
      await connect();
      // Only ours: other suites share the table.
      await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.key, "calendar-backoff:%"));
      await db.delete(interviews).where(eq(interviews.workspaceId, fx.workspaceId));
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });
    afterAll(async () => {
      await fx.cleanup();
      await other.cleanup();
    });

    it("makes one event however often it is asked, two workers at once included", async () => {
      const row = await interview();
      // Slow answers, so both workers really are under way at once.
      fake.state.before = () => new Promise((resolve) => setTimeout(resolve, 150));
      const results = await Promise.all([upsert(row.id), upsert(row.id)]);
      fake.state.before = null;
      expect(results.map((r) => r.ok)).toEqual([true, true]);
      await upsert(row.id);
      expect(events.size).toBe(1);
      const id = provider === "google" ? (await stored(row.id)).gcalEventId : (await stored(row.id)).outlookEventId;
      expect([...events.keys()]).toEqual([id]);
    });

    it("finds the event again when the answer to its create was lost", async () => {
      const row = await interview();
      fake.state.loseNextCreate = true;
      expect((await upsert(row.id)).ok).toBe(false);
      expect((await upsert(row.id, { start: at(2) })).ok).toBe(true);
      expect(events.size).toBe(1);
    });

    it("moves the same event and removes it, once or twice", async () => {
      const row = await interview();
      await upsert(row.id);
      const [first] = [...events.keys()];
      await upsert(row.id, { start: at(3) });
      expect([...events.keys()]).toEqual([first]);
      expect(events.get(first!)!.start).toEqual(at(3));
      expect((await cancel(row.id, first!)).ok).toBe(true);
      expect((await cancel(row.id, first!)).ok).toBe(true);
      expect(events.size).toBe(0);
    });

    it("reports a provider failure as a code, without what the provider said", async () => {
      const row = await interview();
      fake.state.fail = { status: 503 };
      const result = await upsert(row.id);
      expect(result).toEqual({ ok: false, reason: "transient" });
      expect(JSON.stringify(logged)).not.toContain("graph-token");
      expect(JSON.stringify(logged)).not.toContain("google-token");
    });

    it("names its writer", async () => {
      expect((await calendarCapabilities(fx.workspaceId)).write).toBe(ref);
      expect((await calendarCapabilities(other.workspaceId)).write).toBeNull();
    });

    it("leaves a provider that throttles writes alone until it says", async () => {
      if (provider !== "outlook") return;
      fake.state.fail = { status: 429, retryAfter: "120" };
      const row = await interview();
      expect((await upsert(row.id)).ok).toBe(false);
      const made = fake.requests.length;
      fake.state.fail = null;
      expect((await upsert(row.id)).ok).toBe(false);
      expect(fake.requests.length).toBe(made);
    });
  },
);

describe.skipIf(!runPipelineIntegration)("calendar port, Outlook only", () => {
  const fake = fakeCalendars();
  let fx: InterviewFixture;
  const start = new Date(Math.ceil(Date.now() / HOUR) * HOUR + 72 * HOUR);

  const interview = async (over: Partial<typeof interviews.$inferInsert> = {}) =>
    (
      await db
        .insert(interviews)
        .values({
          workspaceId: fx.workspaceId,
          applicationId: fx.applicationId,
          candidateId: fx.candidateId,
          jobId: fx.jobId,
          scheduledAt: start,
          ...over,
        })
        .returning()
    )[0]!;
  const upsert = (id: string) =>
    upsertCalendarEvent({
      workspaceId: fx.workspaceId,
      interviewId: id,
      title: "Technical interview",
      start,
      durationMins: 60,
      timeZone: "UTC",
      attendees: [],
    });

  beforeAll(async () => {
    fx = await createInterviewFixture();
  });
  beforeEach(async () => {
    fake.install();
    fake.reset();
    // Only ours: other suites share the table.
      await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.key, "calendar-backoff:%"));
    await db.delete(interviewSyncs).where(eq(interviewSyncs.workspaceId, fx.workspaceId));
    await db.delete(interviews).where(eq(interviews.workspaceId, fx.workspaceId));
    await connectCalendars(fx.workspaceId, { outlook: true, writeOutlook: true });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    await fx.cleanup();
  });

  it("writes nothing until someone turns writing on", async () => {
    await connectCalendars(fx.workspaceId, { outlook: true });
    expect((await calendarCapabilities(fx.workspaceId)).write).toBeNull();
    expect(await upsert((await interview()).id)).toEqual({ ok: false, reason: "not_connected" });
    expect(fake.outlook.size).toBe(0);
  });

  it("prefers Outlook once chosen, and leaves events already in Google there", async () => {
    await connectCalendars(fx.workspaceId, { google: true, outlook: true, writeOutlook: true });
    expect((await calendarCapabilities(fx.workspaceId)).write).toBe("outlook_calendar");
    expect(await calendarTarget(fx.workspaceId, { gcalEventId: "harlold", outlookEventId: null })).toMatchObject({
      provider: "google_calendar",
    });
    await connectCalendars(fx.workspaceId, { google: true, outlook: true });
    expect((await calendarCapabilities(fx.workspaceId)).write).toBe("google_calendar");
  });

  it("brings back an event someone deleted by hand, still only one", async () => {
    const row = await interview();
    await upsert(row.id);
    fake.outlook.clear();
    expect((await upsert(row.id)).ok).toBe(true);
    expect(fake.outlook.size).toBe(1);
    fake.outlook.clear();
    expect(
      await cancelCalendarEvent({
        workspaceId: fx.workspaceId,
        interviewId: row.id,
        ref: { provider: "outlook_calendar", eventId: "AAMk-gone" },
      }),
    ).toEqual({ ok: true });
  });

  it("takes the event Graph says it already has", async () => {
    const row = await interview();
    fake.state.conflictNextCreate = true;
    expect((await upsert(row.id)).ok).toBe(true);
    expect([...fake.outlook.keys()]).toEqual([
      (await db.select().from(interviews).where(eq(interviews.id, row.id)))[0]!.outlookEventId,
    ]);
  });

  it("removes a guest list that became empty", async () => {
    const row = await interview();
    const change = (attendees: string[]) =>
      upsertCalendarEvent({
        workspaceId: fx.workspaceId,
        interviewId: row.id,
        title: "Technical interview",
        start,
        durationMins: 60,
        timeZone: "UTC",
        attendees,
      });
    await change(["someone@example.test"]);
    await change([]);
    expect([...fake.outlook.values()][0]!.body.attendees).toEqual([]);
  });

  it("looks for an event whose answer was lost before calling it cancelled", async () => {
    const row = await interview();
    fake.state.loseNextCreate = true;
    expect((await upsert(row.id)).ok).toBe(false);
    expect(fake.outlook.size).toBe(1);
    const cancel = () =>
      cancelCalendarEvent({
        workspaceId: fx.workspaceId,
        interviewId: row.id,
        ref: { provider: "outlook_calendar", eventId: "" },
      });
    fake.state.failLookups = true;
    expect((await cancel()).ok).toBe(false);
    expect(fake.outlook.size).toBe(1);
    fake.state.failLookups = false;
    expect(await cancel()).toEqual({ ok: true });
    expect(fake.outlook.size).toBe(0);
  });

  it("finds an unconfirmed event after the chosen calendar changed", async () => {
    const row = await interview();
    fake.state.calendars = ["cal-1", "cal-2"];
    fake.state.loseNextCreate = true;
    expect((await upsert(row.id)).ok).toBe(false);
    expect([...fake.outlook.values()][0]!.calendarId).toBe("cal-1");
    await db
      .update(workspaceSettings)
      .set({ outlookCalendarId: "cal-2" })
      .where(eq(workspaceSettings.organizationId, fx.workspaceId));
    const cancel = () =>
      cancelCalendarEvent({
        workspaceId: fx.workspaceId,
        interviewId: row.id,
        ref: { provider: "outlook_calendar", eventId: "" },
      });
    expect(await cancel()).toEqual({ ok: true });
    expect(fake.outlook.size).toBe(0);
  });

  it("never starts an online meeting and sends the message as plain text", async () => {
    const row = await interview();
    await upsertCalendarEvent({
      workspaceId: fx.workspaceId,
      interviewId: row.id,
      title: "Technical interview",
      description: "<b>Bring a laptop</b>",
      start,
      durationMins: 60,
      timeZone: "UTC",
      attendees: ["someone@example.test"],
    });
    const sent = [...fake.outlook.values()][0]!.body;
    expect(sent).toMatchObject({ body: { contentType: "text", content: "<b>Bring a laptop</b>" } });
    expect(sent).not.toHaveProperty("isOnlineMeeting");
  });

  it("creates no event for an interview that was canceled meanwhile", async () => {
    const row = await interview({ status: "canceled" });
    expect((await upsert(row.id)).ok).toBe(true);
    expect(fake.outlook.size).toBe(0);
  });
});
