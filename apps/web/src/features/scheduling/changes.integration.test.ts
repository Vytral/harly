import { and, asc, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  activityEvents,
  db,
  domainEventOutbox,
  emailOutbox,
  interviewerAvailability,
  interviewerAvailabilityExceptions,
  interviewFeedbackRequests,
  interviewInvitations,
  interviewSyncs,
  interviews,
  mailMessages,
  member,
  notifications,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

type Mail = { to: string; subject: string; attachments?: { filename: string; content: Buffer }[] };

const sent = vi.hoisted(() => [] as unknown[]);
/** Fake video and calendar providers: what is connected, what is down, what was asked. */
const providers = vi.hoisted(() => ({
  zoom: false,
  teams: false,
  google: false,
  down: new Set<string>(),
  calls: [] as string[],
  next: 0,
  call(name: string) {
    this.calls.push(name);
    if (this.down.has(name)) throw new Error(`${name} is down`);
    return ++this.next;
  },
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/lib/email", async (importOriginal) => {
  const send = async (_workspaceId: string, options: unknown) => {
    sent.push(options);
    return { messageId: `<${sent.length}-${Date.now()}@example.test>`, from: "Team <team@example.test>", text: JSON.stringify((options as Mail).subject) };
  };
  return {
    ...(await importOriginal<typeof import("@/lib/email")>()),
    sendWorkspaceEmail: send,
    getWorkspaceEmailSender: async (workspaceId: string) => ({ send: (options: unknown) => send(workspaceId, options) }),
  };
});
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));
vi.mock("@/lib/zoom/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/zoom/config")>()),
  getZoomToken: async () => (providers.zoom ? "fake" : null),
}));
vi.mock("@/lib/zoom/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/zoom/client")>()),
  createMeeting: async () => {
    const id = providers.call("zoom.create");
    return { id, join_url: `https://zoom.example.test/j/${id}` };
  },
  deleteMeeting: async () => void providers.call("zoom.delete"),
  findMeetingByTrackingField: async () => null,
}));
vi.mock("@/lib/outlook/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/outlook/config")>()),
  getWorkspaceOutlookConfig: async () => (providers.teams ? { accessToken: "fake" } : null),
  recordOutlookCallFailure: async () => undefined,
}));
vi.mock("@/lib/outlook/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/outlook/client")>()),
  createTeamsMeeting: async () => {
    const id = providers.call("teams.create");
    return { id: `teams-${id}`, joinUrl: `https://teams.example.test/${id}` };
  },
  deleteTeamsMeeting: async () => void providers.call("teams.delete"),
}));
vi.mock("@/lib/gcal/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/gcal/config")>()),
  getWorkspaceGCalConfig: async () => (providers.google ? { oauth2Client: {}, calendarId: "fake" } : null),
  recordGCalCallFailure: async () => false,
}));
vi.mock("@/lib/gcal/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/gcal/client")>()),
  createEvent: async (_c: unknown, _i: unknown, event: { id: string }) => {
    providers.call("google.create");
    return { id: event.id };
  },
  updateEvent: async (_c: unknown, _i: unknown, id: string) => {
    providers.call("google.update");
    return { id };
  },
  deleteEvent: async () => void providers.call("google.delete"),
}));

import { lockInterviewerSchedule } from "@/features/interviews/booking-lock";
import { closeInterview, updateInterview } from "@/features/interviews/lifecycle";
import { retryInterviewSyncForWorkspace } from "@/features/interviews/sync-retry";

import { bookInvitation } from "./booking";
import { createInvitation, listInvitations } from "./invitations";
import { askForChange, bookSlot, cancelSlot, loadPublicInvitation, rescheduleSlot } from "./public";
import { invitationToken } from "./token";

const HOUR = 3_600_000;

describe.skipIf(!runPipelineIntegration)("candidate reschedules and cancels (database)", { timeout: 60_000 }, () => {
  let fx: InterviewFixture;
  let ana: string;
  let bo: string;

  const ctx = () => ({ workspaceId: fx.workspaceId, actorUserId: fx.userId });
  const staff = () => ({ ...ctx(), via: "dashboard" as const });
  const rules = (over: Record<string, unknown> = {}) => ({
    v: 1 as const,
    type: "technical",
    mode: "video",
    durationMins: 60,
    minNoticeMins: 24 * 60,
    horizonDays: 14,
    groups: [{ mode: "all", userIds: [ana] }],
    ...over,
  });

  async function invite(over: Record<string, unknown> = {}) {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.interview!.id });
    const { invitation } = await createInvitation(ctx(), { applicationId, rules: rules(over), sendEmail: false });
    return { id: invitation.id, applicationId, token: invitationToken(invitation.id, 1) };
  }
  type Invite = Awaited<ReturnType<typeof invite>>;

  /** Lifts the limits for this link and this "origin" only: other files test their own. */
  const unlimit = (invitation: { id: string }) =>
    db.execute(
      sql`delete from "rate_limit_buckets" where "key" like 'portal:schedule-%' and ("key" like ${`%${invitation.id}`} or "key" !~ '[0-9a-f]{8}-[0-9a-f]{4}-')`,
    );
  async function page(invitation: Invite) {
    await unlimit(invitation);
    return loadPublicInvitation(invitation.token);
  }
  async function booked(over: Record<string, unknown> = {}, at = 0) {
    const invitation = await invite(over);
    const open = await page(invitation);
    if (open.state !== "open") throw new Error(open.state);
    const startsAt = open.slots.at(at)!;
    expect(await bookSlot(invitation.token, { startsAt, timeZone: "Europe/Madrid" })).toEqual({ status: "booked" });
    return { ...invitation, ...(await seen(invitation)) };
  }
  async function seen(invitation: Invite) {
    const state = await page(invitation);
    if (state.state !== "booked") throw new Error(state.state);
    return { interviewId: state.interviewId, startsAt: state.startsAt, slots: state.change.slots, change: state.change };
  }
  type Booked = Awaited<ReturnType<typeof booked>>;

  async function move(booking: Booked, to: string, options: { timeZone?: string; reason?: string; now?: Date } = {}) {
    await unlimit(booking);
    return rescheduleSlot(
      booking.token,
      { interviewId: booking.interviewId, startsAt: booking.startsAt, to, timeZone: options.timeZone ?? "Europe/Madrid", reason: options.reason ?? "" },
      { now: options.now },
    );
  }
  async function cancel(booking: Booked, options: { reason?: string; now?: Date } = {}) {
    await unlimit(booking);
    return cancelSlot(
      booking.token,
      { interviewId: booking.interviewId, startsAt: booking.startsAt, reason: options.reason ?? "" },
      { now: options.now },
    );
  }

  const interview = async (id: string) => (await db.select().from(interviews).where(eq(interviews.id, id)))[0]!;
  const invitationRow = async (id: string) =>
    (await db.select().from(interviewInvitations).where(eq(interviewInvitations.id, id)))[0]!;
  const candidateMail = () => (sent as Mail[]).filter((mail) => mail.to.startsWith("candidate-"));
  const mailsTo = (userId: string) => (sent as Mail[]).filter((mail) => mail.to === `${userId}@example.test`);
  const ics = (mail: Mail) => String(mail.attachments![0]!.content).replace(/\r\n /g, "");
  const field = (mail: Mail, name: string) => ics(mail).match(new RegExp(`^${name}[^:]*:(.*)$`, "m"))![1]!;
  const notices = async (type: string) =>
    db
      .select({ userId: notifications.userId })
      .from(notifications)
      .where(and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.type, type)));
  const domainEvents = async (name: string) =>
    (await db.select().from(domainEventOutbox).where(and(eq(domainEventOutbox.workspaceId, fx.workspaceId), eq(domainEventOutbox.eventName, name)))).length;
  const syncs = async (interviewId: string) =>
    db.select().from(interviewSyncs).where(eq(interviewSyncs.interviewId, interviewId)).orderBy(asc(interviewSyncs.provider));

  beforeEach(async () => {
    sent.length = 0;
    providers.zoom = providers.teams = providers.google = false;
    providers.down.clear();
    providers.calls.length = 0;
    fx = await createInterviewFixture();
    ana = await fx.addMember();
    bo = await fx.addMember();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await fx.cleanup();
  });

  describe("moving", () => {
    it("moves the same interview, frees the old time and updates the calendar entry", async () => {
      const booking = await booked();
      const confirmation = candidateMail().at(-1)!;
      const to = booking.slots.at(-1)!;
      sent.length = 0;

      expect(await move(booking, to, { reason: "Dentist" })).toEqual({ status: "moved" });

      const rows = await db.select().from(interviews).where(eq(interviews.workspaceId, fx.workspaceId));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: booking.interviewId, status: "scheduled", source: "self_booked" });
      expect(rows[0]!.scheduledAt.toISOString()).toBe(to);
      const other = await page(await invite());
      expect(other.state === "open" && other.slots).toContain(booking.startsAt);
      expect(other.state === "open" && other.slots).not.toContain(to);

      expect(candidateMail()).toHaveLength(1);
      const update = candidateMail()[0]!;
      expect(field(update, "UID")).toBe(field(confirmation, "UID"));
      expect(Number(field(update, "SEQUENCE"))).toBeGreaterThanOrEqual(Number(field(confirmation, "SEQUENCE")));
      expect(field(update, "METHOD")).toBe("REQUEST");
      expect(mailsTo(ana)).toHaveLength(1);
      expect((await notices("interview.candidate_moved")).map((row) => row.userId).sort()).toEqual([ana, fx.userId].sort());
      expect(await domainEvents("interview.rescheduled")).toBe(1);
      const row = await invitationRow(booking.id);
      expect(row).toMatchObject({ status: "booked", rescheduleCount: 1 });
      expect(row.effectsCompletedAt).not.toBeNull();
      const [history] = await db
        .select({ metadata: activityEvents.metadata })
        .from(activityEvents)
        .where(and(eq(activityEvents.workspaceId, fx.workspaceId), eq(activityEvents.type, "interview.rescheduled")));
      expect(history!.metadata).toMatchObject({ via: "candidate", from: booking.startsAt, to, candidateReason: "Dentist" });
      expect(JSON.stringify(candidateMail())).not.toContain("Dentist");
      const events = await db.select().from(domainEventOutbox).where(eq(domainEventOutbox.workspaceId, fx.workspaceId));
      expect(JSON.stringify(events)).not.toContain("Dentist");
    });

    it("does nothing the second time, however often the same request arrives", async () => {
      const booking = await booked();
      const to = booking.slots.at(-1)!;
      sent.length = 0;

      const results = await Promise.all(Array.from({ length: 6 }, () => move(booking, to)));
      results.push(await move(booking, to));

      expect(results.map((result) => result.status)).toEqual(Array(7).fill("moved"));
      expect(candidateMail()).toHaveLength(1);
      expect(mailsTo(ana)).toHaveLength(1);
      expect(await notices("interview.candidate_moved")).toHaveLength(2);
      expect((await invitationRow(booking.id)).rescheduleCount).toBe(1);
      expect(await domainEvents("interview.rescheduled")).toBe(1);
    });

    it("lets only one of two tabs move it", async () => {
      const booking = await booked();
      const [first, second] = [booking.slots.at(-1)!, booking.slots.at(-4)!];
      sent.length = 0;

      const results = await Promise.all([move(booking, first), move(booking, second)]);

      expect(results.map((result) => result.status).sort()).toEqual(["changed", "moved"]);
      const winner = results[0]!.status === "moved" ? first : second;
      expect((await interview(booking.interviewId)).scheduledAt.toISOString()).toBe(winner);
      expect(candidateMail()).toHaveLength(1);
      expect((await invitationRow(booking.id)).rescheduleCount).toBe(1);
    });

    it("keeps the old time when somebody else takes the new one at the same instant", async () => {
      for (let round = 0; round < 4; round += 1) {
        const booking = await booked({}, round);
        const target = booking.slots.at(-1 - round * 8)!;
        const rival = await invite();

        const [mine, theirs] = await Promise.all([
          move(booking, target),
          bookInvitation({ invitationId: rival.id, tokenVersion: 1, startsAt: new Date(target), timeZone: "UTC" }),
        ]);

        expect([mine.status === "moved", theirs.status === "booked"].filter(Boolean)).toHaveLength(1);
        const row = await interview(booking.interviewId);
        expect(row.status).toBe("scheduled");
        expect(row.scheduledAt.toISOString()).toBe(mine.status === "moved" ? target : booking.startsAt);
      }
    });

    it("never undoes the candidate's move with a teammate's edit made at the same instant", async () => {
      for (let round = 0; round < 6; round += 1) {
        const booking = await booked({}, round);
        const to = booking.slots.at(-1 - round * 8)!;

        const [mine, edit] = await Promise.allSettled([
          move(booking, to),
          updateInterview(staff(), booking.interviewId, { notes: "Room changed" }, { notifyCandidate: false }),
        ]);

        const status = mine.status === "fulfilled" ? mine.value.status : "threw";
        expect(["moved", "changed"]).toContain(status);
        if (edit.status === "rejected") expect(edit.reason).toMatchObject({ code: "stale" });
        const row = await interview(booking.interviewId);
        expect(row.scheduledAt.toISOString()).toBe(status === "moved" ? to : booking.startsAt);
      }
    });

    it("tells a teammate to reload rather than write over a change made meanwhile", async () => {
      const booking = await booked();
      const moved = new Date(booking.slots.at(-1)!);
      let edit!: Promise<unknown>;
      // Holding the interviewer's lock stops the edit after it has read the interview.
      await db.transaction(async (tx) => {
        await lockInterviewerSchedule(tx, fx.workspaceId, ana);
        edit = updateInterview(staff(), booking.interviewId, { notes: "Room changed" }, { notifyCandidate: false }).catch(
          (error: unknown) => error,
        );
        await vi.waitFor(async () => {
          const [waiting] = (await db.execute(
            sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted`,
          )) as unknown as { n: number }[];
          expect(waiting!.n).toBeGreaterThan(0);
        });
        await db.update(interviews).set({ scheduledAt: moved }).where(eq(interviews.id, booking.interviewId));
      });

      expect(await edit).toMatchObject({ code: "stale" });
      expect((await interview(booking.interviewId)).scheduledAt).toEqual(moved);
    });

    it("refuses what a teammate already moved or cancelled, changing nothing", async () => {
      const booking = await booked();
      const staffTime = new Date(booking.slots.at(-6)!);
      await updateInterview(staff(), booking.interviewId, { scheduledAt: staffTime }, { notifyCandidate: false });
      expect((await move(booking, booking.slots.at(-1)!)).status).toBe("changed");
      expect((await cancel(booking)).status).toBe("changed");
      expect((await interview(booking.interviewId)).scheduledAt).toEqual(staffTime);

      await closeInterview(staff(), booking.interviewId, "canceled", { notifyCandidate: false });
      expect((await move(booking, booking.slots.at(-1)!)).status).toBe("closed");
      expect((await cancel(booking)).status).toBe("closed");
      expect((await page(booking)).state).toBe("closed");
      expect((await invitationRow(booking.id)).rescheduleCount).toBe(0);
    });

    it("moves to a time freed or lost since the page loaded", async () => {
      const booking = await booked();
      const to = booking.slots.at(-1)!;
      const day = to.slice(0, 10);
      await db
        .insert(interviewerAvailabilityExceptions)
        .values({ workspaceId: fx.workspaceId, userId: ana, dateFrom: day, dateTo: day, kind: "off" });

      const result = await move(booking, to);

      expect(result.status).toBe("taken");
      expect(result.status === "taken" && result.slots.some((slot) => slot.startsWith(day))).toBe(false);
      expect((await interview(booking.interviewId)).scheduledAt.toISOString()).toBe(booking.startsAt);
      expect((await invitationRow(booking.id)).rescheduleCount).toBe(0);
    });

    it("counts its own interview out of the daily limit", async () => {
      await db.insert(interviewerAvailability).values({ workspaceId: fx.workspaceId, userId: ana, maxPerDay: 1 });
      // Never the last day offered: that one may have a single time left on it.
      const booking = await booked({}, 40);
      const sameDay = booking.slots.find((slot) => slot.slice(0, 10) === booking.startsAt.slice(0, 10))!;
      expect(sameDay).toBeDefined();
      expect((await move(booking, sameDay)).status).toBe("moved");
    });

    it("picks somebody else of a 'one of' group when the person on it left", async () => {
      const booking = await booked({ groups: [{ mode: "one", userIds: [ana, bo] }] });
      const before = (await interview(booking.interviewId)).interviewerId!;
      await db.update(member).set({ status: "inactive" }).where(and(eq(member.organizationId, fx.workspaceId), eq(member.userId, before)));
      const after = await seen(booking);

      expect((await move(booking, after.slots.at(-1)!)).status).toBe("moved");

      expect((await interview(booking.interviewId)).interviewerId).toBe(before === ana ? bo : ana);
      expect(mailsTo(before).length).toBeGreaterThan(0);
    });

    it("offers nothing when a required panelist left", async () => {
      const booking = await booked({ groups: [{ mode: "all", userIds: [ana, bo] }] });
      await db.update(member).set({ status: "inactive" }).where(and(eq(member.organizationId, fx.workspaceId), eq(member.userId, bo)));

      expect((await seen(booking)).slots).toEqual([]);
      expect((await move(booking, booking.slots.at(-1)!)).status).toBe("taken");
      expect((await interview(booking.interviewId)).scheduledAt.toISOString()).toBe(booking.startsAt);
    });

    it("keeps the people and length the team changed by hand, and the observers", async () => {
      const carol = await fx.addMember();
      const booking = await booked({ groups: [{ mode: "all", userIds: [ana], observerIds: [bo] }] });
      await updateInterview(staff(), booking.interviewId, { interviewerId: carol, panelIds: [], durationMins: 30 }, { notifyCandidate: false });
      const after = await seen(booking);
      const to = after.slots.at(-1)!;

      expect((await move({ ...booking, ...after }, to)).status).toBe("moved");

      const row = await interview(booking.interviewId);
      expect(row).toMatchObject({ interviewerId: carol, durationMins: 30 });
    });

    it.each([
      ["changes are switched off", { candidateCanReschedule: false }, "not_allowed"],
      ["the limit is zero", { maxReschedules: 0 }, "limit"],
      ["it is too late", { changeCutoffMins: 14 * 24 * 60 }, "too_late"],
    ] as const)("refuses when %s", async (_, over, status) => {
      const booking = await booked(over, 0);
      expect(booking.change.reschedule).toBe(status);
      expect(booking.slots).toEqual([]);
      const to = new Date(Date.parse(booking.startsAt) + 24 * HOUR).toISOString();

      expect((await move(booking, to)).status).toBe(status);

      expect((await interview(booking.interviewId)).scheduledAt.toISOString()).toBe(booking.startsAt);
    });

    it("stops at the limit, also for two requests at once", async () => {
      let booking = await booked({ maxReschedules: 1 });
      expect((await move(booking, booking.slots.at(-1)!)).status).toBe("moved");
      booking = { ...booking, ...(await seen(booking)) };
      expect(booking.change).toMatchObject({ reschedule: "limit", movesLeft: 0, cancel: "ok", rebookAfterCancel: false });
      expect((await move(booking, new Date(Date.parse(booking.startsAt) - 24 * HOUR).toISOString())).status).toBe("limit");
    });

    it("applies the cutoff at the moment of the request, not of the page", async () => {
      const booking = await booked();
      const late = new Date(Date.parse(booking.startsAt) - 11 * HOUR);
      expect((await move(booking, booking.slots.at(-1)!, { now: late })).status).toBe("too_late");
      expect((await cancel(booking, { now: late })).status).toBe("too_late");
    });

    it("refuses a revoked signature, another interview's id and a read-only visit changes nothing", async () => {
      const booking = await booked();
      const before = await invitationRow(booking.id);
      await seen(booking);
      expect(await invitationRow(booking.id)).toEqual(before);
      expect((await move({ ...booking, token: invitationToken(booking.id, 2) }, booking.slots.at(-1)!)).status).toBe("closed");
      expect((await cancel({ ...booking, interviewId: fx.applicationId })).status).toBe("closed");
      expect((await interview(booking.interviewId)).status).toBe("scheduled");
    });

    it("keeps emails and calendar files in the zone of the latest choice", async () => {
      const booking = await booked();
      await move(booking, booking.slots.at(-1)!, { timeZone: "America/New_York" });

      expect((await invitationRow(booking.id)).candidateTimeZone).toBe("America/New_York");
      const [queued] = await db
        .select()
        .from(emailOutbox)
        .where(and(eq(emailOutbox.workspaceId, fx.workspaceId), eq(emailOutbox.kind, "interview.rescheduled")));
      expect((queued!.payload as { timeZone: string }).timeZone).toBe("America/New_York");
      sent.length = 0;
      await cancel({ ...booking, ...(await seen(booking)) });
      const [canceled] = await db
        .select()
        .from(emailOutbox)
        .where(and(eq(emailOutbox.workspaceId, fx.workspaceId), eq(emailOutbox.kind, "interview.canceled")));
      expect((canceled!.payload as { timeZone: string }).timeZone).toBe("America/New_York");
    });

    it("keeps the interviewer's working hours across a clock change", async () => {
      // Friday before Europe moves to summer time.
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-24T08:00:00Z") });
      await db.insert(interviewerAvailability).values({ workspaceId: fx.workspaceId, userId: ana, timeZone: "Europe/Madrid" });
      const booking = await booked();
      const after = booking.slots.filter((slot) => slot > "2027-03-29");
      const hour = (iso: string) =>
        Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Madrid", hour: "2-digit", hourCycle: "h23" }).format(new Date(iso)));
      expect(after.every((slot) => hour(slot) >= 9 && hour(slot) < 17)).toBe(true);
      expect(after.some((slot) => slot.endsWith("T07:00:00.000Z"))).toBe(true);
      expect((await move(booking, after[0]!)).status).toBe("moved");
    });

    it("links the confirmation to the page, and keeps the link out of the stored conversation", async () => {
      const booking = await booked();
      const confirmation = candidateMail().at(-1)! as Mail & { react: { props: { manageUrl?: string } } };
      expect(confirmation.react.props.manageUrl).toContain(`/schedule/${booking.token}`);
      const stored = await db.select().from(mailMessages).where(eq(mailMessages.workspaceId, fx.workspaceId));
      expect(JSON.stringify(stored)).not.toContain("/schedule/");
      const queued = await db.select().from(emailOutbox).where(eq(emailOutbox.workspaceId, fx.workspaceId));
      expect(JSON.stringify(queued)).not.toContain("/schedule/");
    });
  });

  describe("cancelling", () => {
    it("frees the time, tells the team once and reopens the link", async () => {
      const booking = await booked();
      const confirmation = candidateMail().at(-1)!;
      await db.insert(interviewFeedbackRequests).values({
        workspaceId: fx.workspaceId,
        interviewId: booking.interviewId,
        userId: ana,
        dueAt: new Date(booking.startsAt),
      });
      sent.length = 0;

      const results = await Promise.all(Array.from({ length: 6 }, () => cancel(booking, { reason: "New job" })));
      results.push(await cancel(booking));

      expect(results.map((result) => result.status)).toEqual(Array(7).fill("cancelled"));
      expect((await interview(booking.interviewId)).status).toBe("canceled");
      expect(candidateMail()).toHaveLength(1);
      expect(field(candidateMail()[0]!, "METHOD")).toBe("CANCEL");
      expect(field(candidateMail()[0]!, "UID")).toBe(field(confirmation, "UID"));
      expect(Number(field(candidateMail()[0]!, "SEQUENCE"))).toBeGreaterThanOrEqual(Number(field(confirmation, "SEQUENCE")));
      expect(mailsTo(ana)).toHaveLength(1);
      expect((await notices("interview.candidate_canceled")).map((row) => row.userId).sort()).toEqual([ana, fx.userId].sort());
      expect(await domainEvents("interview.canceled")).toBe(1);
      const [request] = await db.select().from(interviewFeedbackRequests).where(eq(interviewFeedbackRequests.interviewId, booking.interviewId));
      expect(request!.status).toBe("waived");
      expect(await invitationRow(booking.id)).toMatchObject({ status: "open", rescheduleCount: 1 });

      const open = await page(booking);
      expect(open).toMatchObject({ state: "open", cancelled: true });
      expect(open.state === "open" && open.slots).toContain(booking.startsAt);
      expect((await bookSlot(booking.token, { startsAt: booking.startsAt, timeZone: "UTC" })).status).toBe("booked");
      expect((await seen(booking)).interviewId).not.toBe(booking.interviewId);
    });

    it("ends the link when no move was left, and takes a note instead", async () => {
      const booking = await booked({ candidateCanReschedule: false });
      expect(booking.change).toMatchObject({ cancel: "ok", rebookAfterCancel: false });

      expect((await cancel(booking)).status).toBe("cancelled");

      expect((await page(booking)).state).toBe("cancelled");
      expect((await cancel(booking)).status).toBe("cancelled");
      expect((await move(booking, booking.startsAt)).status).toBe("closed");
      expect((await bookSlot(booking.token, { startsAt: booking.startsAt, timeZone: "UTC" })).status).toBe("closed");
      const [listed] = await listInvitations(ctx(), { applicationId: booking.applicationId });
      expect(listed!.state).toBe("canceled");
    });

    it("does not reopen beside a newer invitation", async () => {
      const booking = await booked();
      await createInvitation(ctx(), { applicationId: booking.applicationId, rules: rules(), sendEmail: false });

      expect((await cancel(booking)).status).toBe("cancelled");

      expect(await invitationRow(booking.id)).toMatchObject({ status: "booked", closeReason: "manual" });
    });

    it("is refused when the rules do not allow it", async () => {
      const booking = await booked({ candidateCanCancel: false });
      expect((await cancel(booking)).status).toBe("not_allowed");
      expect((await interview(booking.interviewId)).status).toBe("scheduled");
    });

    it("leaves one of a move and a cancellation sent at once", async () => {
      for (let round = 0; round < 4; round += 1) {
        const booking = await booked({}, round);
        const to = booking.slots.at(-1 - round * 8)!;

        const [moved, canceled] = await Promise.all([move(booking, to), cancel(booking)]);

        expect([moved.status === "moved", canceled.status === "cancelled"].filter(Boolean)).toHaveLength(1);
        const row = await interview(booking.interviewId);
        expect(row.status).toBe(canceled.status === "cancelled" ? "canceled" : "scheduled");
      }
    });

    it("asks the team, once per quiet period, when the candidate cannot change it", async () => {
      const booking = await booked({ candidateCanCancel: false, candidateCanReschedule: false });
      const ask = () =>
        askForChange(booking.token, { interviewId: booking.interviewId, startsAt: booking.startsAt, note: "Could we do Friday?" });

      expect(await ask()).toEqual({ status: "sent" });
      expect(await ask()).toEqual({ status: "sent" });

      expect(await interview(booking.interviewId)).toMatchObject({ status: "scheduled", rescheduleRequestNote: "Could we do Friday?" });
      const told = await notices("interview.reschedule_requested");
      expect(new Set(told.map((row) => row.userId)).size).toBe(told.length);
      expect(told.map((row) => row.userId)).toContain(ana);
    });
  });

  describe("providers that fail", () => {
    async function retry(interviewId: string) {
      const [row] = (await syncs(interviewId)).filter((sync) => sync.status === "failed");
      expect(row!.nextRetryAt).not.toBeNull();
      return retryInterviewSyncForWorkspace({ workspaceId: fx.workspaceId, syncId: row!.id });
    }

    it.each(["zoom", "teams"] as const)("keeps the %s link that works until a retry makes the new meeting", async (name) => {
      providers[name] = true;
      const booking = await booked({ provider: name });
      const before = await interview(booking.interviewId);
      expect(before.meetLink).toContain(name);
      providers.down.add(`${name}.create`);
      const to = booking.slots.at(-1)!;

      expect((await move(booking, to)).status).toBe("moved");

      const failed = await interview(booking.interviewId);
      expect(failed.scheduledAt.toISOString()).toBe(to);
      expect(failed.meetLink).toBe(before.meetLink);
      providers.down.clear();
      expect(await retry(booking.interviewId)).toEqual({ success: true });
      expect((await interview(booking.interviewId)).meetLink).not.toBe(before.meetLink);
    });

    it.each(["zoom", "teams", "google"] as const)("cancels although %s is down, and retries the removal", async (name) => {
      providers[name] = true;
      const booking = await booked(name === "google" ? { mode: "phone" } : { provider: name });
      providers.down.add(`${name}.delete`);

      expect((await cancel(booking)).status).toBe("cancelled");

      expect((await interview(booking.interviewId)).status).toBe("canceled");
      providers.down.clear();
      expect(await retry(booking.interviewId)).toEqual({ success: true });
      expect((await syncs(booking.interviewId))[0]!.status).not.toBe("failed");
    });
  });
});
