import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  activityEvents,
  applications,
  db,
  domainEventOutbox,
  emailOutbox,
  interviewHolds,
  interviewInvitations,
  interviews,
  interviewSyncs,
  notifications,
  rateLimitBuckets,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const mail = vi.hoisted(() => [] as Array<{ workspaceId: string; to: string; subject: string }>);
/** Stands for a process that dies, or keeps failing, before the effects run. */
const effects = vi.hoisted(() => ({ broken: false }));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/lib/email", async (importOriginal) => {
  const send = async (workspaceId: string, options: { to: string; subject: string }) => {
    mail.push({ workspaceId, to: options.to, subject: options.subject });
    return { messageId: `<${mail.length}-${Date.now()}@example.test>`, from: "Team <team@example.test>", text: "" };
  };
  return {
    ...(await importOriginal<typeof import("@/lib/email")>()),
    sendWorkspaceEmail: send,
    getWorkspaceEmailSender: async (workspaceId: string) => ({
      send: (options: { to: string; subject: string }) => send(workspaceId, options),
    }),
  };
});
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));
/** A video provider that only remembers what it was asked. */
const zoom = vi.hoisted(() => ({ connected: false, replaced: 0, fails: false }));
vi.mock("@/lib/zoom/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/zoom/config")>()),
  getZoomToken: vi.fn(async () => (zoom.connected ? "synthetic-token" : null)),
}));
vi.mock("@/lib/zoom/sync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/zoom/sync")>()),
  replaceInterviewToZoom: vi.fn(async (input: { interviewId: string }) => {
    if (zoom.fails) return { ok: false, reason: "create_failed" };
    zoom.replaced += 1;
    const { db, interviews } = await import("@harly/db");
    const { eq } = await import("drizzle-orm");
    const meetingId = `meeting-${zoom.replaced + 1}`;
    const joinUrl = `https://zoom.example.test/j/${meetingId}`;
    await db.update(interviews).set({ zoomMeetingId: meetingId, meetLink: joinUrl }).where(eq(interviews.id, input.interviewId));
    return { ok: true, meetingId, joinUrl };
  }),
}));
vi.mock("@/features/interviews/delivery", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/interviews/delivery")>();
  return {
    ...actual,
    runInterviewEffects: async (input: Parameters<typeof actual.runInterviewEffects>[0]) => {
      if (effects.broken) throw new Error("the process died");
      return actual.runInterviewEffects(input);
    },
  };
});

import { transitionApplications } from "@/features/applications/transitions";
import { cancelInterviewsAfterRejectionNotice } from "@/features/interviews/closed-applications";
import {
  completeBookingEffects,
  MAX_EFFECT_ATTEMPTS,
  notifyAbandonedSyncs,
  sendLinkReadyEmails,
} from "@/features/interviews/effects-sweep";
import { retryInterviewSyncForWorkspace } from "@/features/interviews/sync-retry";
import { processEmailOutbox } from "@/lib/email/outbox-processor";
import { allowAllActor } from "@/test-support/transition-actor";

import { bookInvitation } from "./booking";
import { cancelBooking, moveBooking } from "./changes";
import { revokeLeftoverInvitations } from "./closed";
import { createInvitation, revokeInvitation, updateInvitation } from "./invitations";
import { loadPublicInvitation, sendNoTimesNote } from "./public";
import { invitationToken } from "./token";
import { expireInvitations, remindUnbookedInvitations } from "./upkeep";

const MINUTE = 60_000;
const DAY = 86_400_000;
const later = (ms: number) => new Date(Date.now() + ms);

describe.skipIf(!runPipelineIntegration)("interview upkeep (database)", () => {
  let fx: InterviewFixture;
  let other: InterviewFixture;
  let ana: string;

  const ctx = (fixture = fx) => ({ workspaceId: fixture.workspaceId, actorUserId: fixture.userId });
  const only = () => ({ workspaceId: fx.workspaceId });
  const rules = (over: Record<string, unknown> = {}, userId = ana) => ({
    v: 1 as const,
    type: "technical",
    mode: "video",
    durationMins: 60,
    groups: [{ mode: "all", userIds: [userId] }],
    ...over,
  });

  async function invite(over: Record<string, unknown> = {}, options: { sendEmail?: boolean; fixture?: InterviewFixture; userId?: string } = {}) {
    const fixture = options.fixture ?? fx;
    const application = await fixture.addApplication({ stageId: fixture.stages.interview!.id });
    const { invitation } = await createInvitation(ctx(fixture), {
      applicationId: application.applicationId,
      rules: rules(over, options.userId ?? ana),
      sendEmail: options.sendEmail ?? true,
    });
    return { ...(await row(invitation.id)), email: await emailOf(application.candidateId) };
  }
  const emailOf = async (candidateId: string) =>
    ((await db.execute(sql`select "email" from "candidates" where "id" = ${candidateId}`)) as unknown as Array<{ email: string }>)[0]!.email;
  const row = async (id: string) =>
    (await db.select().from(interviewInvitations).where(eq(interviewInvitations.id, id)))[0]!;
  async function book(invitation: { id: string; tokenVersion: number }) {
    const page = await loadPublicInvitation(invitationToken(invitation.id, invitation.tokenVersion));
    if (page.state !== "open") throw new Error(`not open: ${page.state}`);
    const outcome = await bookInvitation({
      invitationId: invitation.id,
      tokenVersion: invitation.tokenVersion,
      startsAt: new Date(page.slots[0]!),
      timeZone: "Europe/Madrid",
    });
    expect(outcome.status).toBe("booked");
    return (await row(invitation.id)).interviewId!;
  }
  const outbox = (kind: string, workspaceId = fx.workspaceId) =>
    db.select().from(emailOutbox).where(and(eq(emailOutbox.workspaceId, workspaceId), eq(emailOutbox.kind, kind)));
  const notices = (type: string) =>
    db.select().from(notifications).where(and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.type, type)));
  const events = async (name: string) =>
    (await db.select().from(domainEventOutbox).where(eq(domainEventOutbox.workspaceId, fx.workspaceId))).filter(
      (event) => event.eventName === name,
    );
  const flush = () => processEmailOutbox({ workspaceId: fx.workspaceId });
  const reject = async (applicationId: string, emailDelayHours?: 1 | 24) => {
    await transitionApplications({
      workspaceId: fx.workspaceId,
      actor: allowAllActor(fx.userId),
      applicationIds: [applicationId],
      transition: {
        kind: "reject",
        rejection: { reasonCode: "other", templateId: null, sendEmail: Boolean(emailDelayHours), emailDelayHours },
      },
    });
  };

  beforeAll(async () => {
    other = await createInterviewFixture();
  });
  afterAll(async () => {
    await other.cleanup();
  });
  beforeEach(async () => {
    mail.length = 0;
    effects.broken = false;
    zoom.connected = false;
    zoom.replaced = 0;
    zoom.fails = false;
    fx = await createInterviewFixture();
    ana = await fx.addMember();
    await db.execute(sql`delete from "rate_limit_buckets" where "key" like 'portal:schedule-%' and "key" !~ '[0-9a-f]{8}-[0-9a-f]{4}-'`);
  });
  afterEach(async () => {
    await fx.cleanup();
  });

  describe("effects of a booking that the request did not finish", () => {
    async function crashed() {
      const invitation = await invite({}, { sendEmail: false });
      effects.broken = true;
      const interviewId = await book(invitation);
      effects.broken = false;
      expect((await row(invitation.id)).effectsCompletedAt).toBeNull();
      expect(await outbox("interview.scheduled")).toHaveLength(0);
      return { invitation, interviewId };
    }

    it("leaves the request two minutes, then sends the confirmation once, with two schedulers", async () => {
      const { invitation } = await crashed();

      expect(await completeBookingEffects({ only: only() })).toMatchObject({ completed: 0 });
      const now = later(3 * MINUTE);
      await Promise.all([completeBookingEffects({ now, only: only() }), completeBookingEffects({ now, only: only() })]);
      await completeBookingEffects({ now: later(10 * MINUTE), only: only() });

      expect(await outbox("interview.scheduled")).toHaveLength(1);
      expect(mail.filter((sent) => sent.to === invitation.email)).toHaveLength(1);
      expect((await row(invitation.id)).effectsCompletedAt).not.toBeNull();
      expect(await notices("interview.booked")).not.toHaveLength(0);
    });

    it("does not repeat an email that left before the process died", async () => {
      const invitation = await invite({}, { sendEmail: false });
      await book(invitation);
      const sent = mail.length;
      expect(sent).toBeGreaterThan(0);
      await db.update(interviewInvitations).set({ effectsCompletedAt: null }).where(eq(interviewInvitations.id, invitation.id));

      expect(await completeBookingEffects({ now: later(3 * MINUTE), only: only() })).toMatchObject({ completed: 1 });
      await flush();

      expect(mail).toHaveLength(sent);
    });

    it("backs off, stops after the last attempt and tells the team once", async () => {
      const { invitation, interviewId } = await crashed();
      effects.broken = true;
      let now = later(3 * MINUTE);
      expect(await completeBookingEffects({ now, only: only() })).toMatchObject({ failed: 1 });
      // Not due again yet.
      expect(await completeBookingEffects({ now: new Date(now.getTime() + MINUTE), only: only() })).toMatchObject({ failed: 0 });
      for (let attempt = 2; attempt <= MAX_EFFECT_ATTEMPTS; attempt += 1) {
        now = new Date(now.getTime() + DAY / 12);
        expect(await completeBookingEffects({ now, only: only() })).toMatchObject({ failed: 1 });
      }
      now = new Date(now.getTime() + DAY / 4);
      expect(await completeBookingEffects({ now, only: only() })).toMatchObject({ gaveUp: 1 });
      expect(await completeBookingEffects({ now: new Date(now.getTime() + DAY / 4), only: only() })).toEqual({ completed: 0, failed: 0, gaveUp: 0 });

      expect(await notices("interview.effects_failed")).not.toHaveLength(0);
      const activity = await db.select().from(activityEvents).where(and(eq(activityEvents.workspaceId, fx.workspaceId), eq(activityEvents.type, "interview.effects_failed")));
      expect(activity).toHaveLength(1);
      expect((await row(invitation.id)).effectsCompletedAt).toBeNull();
      await db.delete(rateLimitBuckets).where(eq(rateLimitBuckets.key, `interview-effects:${interviewId}`));
    });

    it("owes nothing for an interview that was cancelled or has started", async () => {
      const { invitation, interviewId } = await crashed();
      await db.update(interviews).set({ status: "canceled" }).where(eq(interviews.id, interviewId));

      await completeBookingEffects({ now: later(3 * MINUTE), only: only() });

      expect(mail).toHaveLength(0);
      expect((await row(invitation.id)).effectsCompletedAt).not.toBeNull();
    });

    it("sends 'your link is ready' once when a provider made it after the confirmation", async () => {
      const invitation = await invite({}, { sendEmail: false });
      const interviewId = await book(invitation);
      mail.length = 0;
      expect(await sendLinkReadyEmails({ only: only() })).toBe(0);

      await db.update(interviews).set({ meetLink: "https://meet.example.test/abc", jitsiRoom: "abc" }).where(eq(interviews.id, interviewId));
      await Promise.all([sendLinkReadyEmails({ only: only() }), sendLinkReadyEmails({ only: only() })]);
      await flush();
      expect(await sendLinkReadyEmails({ only: only() })).toBe(0);

      expect(await outbox("interview.link.ready")).toHaveLength(1);
      expect(mail.filter((sent) => sent.to === invitation.email)).toHaveLength(1);
    });

    it("does not announce a link the team typed, and drops a queued one that changed", async () => {
      const invitation = await invite({}, { sendEmail: false });
      const interviewId = await book(invitation);
      mail.length = 0;
      await db.update(interviews).set({ meetLink: "https://rooms.example.test/typed" }).where(eq(interviews.id, interviewId));
      expect(await sendLinkReadyEmails({ only: only() })).toBe(0);

      await db.update(interviews).set({ jitsiRoom: "first", meetLink: "https://meet.example.test/first" }).where(eq(interviews.id, interviewId));
      expect(await sendLinkReadyEmails({ only: only() })).toBe(1);
      await db.update(interviews).set({ meetLink: "https://meet.example.test/second" }).where(eq(interviews.id, interviewId));
      await flush();

      expect((await outbox("interview.link.ready"))[0]!.status).toBe("cancelled");
      expect(mail).toHaveLength(0);
    });

    it("tells the team once when the retry ledger gives up", async () => {
      const invitation = await invite({}, { sendEmail: false });
      const interviewId = await book(invitation);
      await db.insert(interviewSyncs).values({ workspaceId: fx.workspaceId, interviewId, provider: "zoom", operation: "upsert", status: "abandoned" });

      expect(await notifyAbandonedSyncs({ only: only() })).toBe(1);
      expect(await notifyAbandonedSyncs({ only: only() })).toBe(0);
      expect(await notices("interview.effects_failed")).not.toHaveLength(0);
    });
  });

  describe("reminders of a link nobody used", () => {
    const remind = (ms: number) => remindUnbookedInvitations({ now: later(ms), only: only() });
    const reminders = async (id: string) =>
      (await outbox("interview.invitation")).filter((entry) => {
        const payload = entry.payload as { invitationId?: string; reminder?: boolean };
        return payload.invitationId === id && payload.reminder;
      });

    it("reminds on the days the rules name, once with two schedulers", async () => {
      const invitation = await invite();
      mail.length = 0;
      expect(await remind(2 * DAY - MINUTE)).toBe(0);

      await Promise.all([remind(2 * DAY + MINUTE), remind(2 * DAY + MINUTE)]);
      await remind(3 * DAY);
      expect(await reminders(invitation.id)).toHaveLength(1);
      expect(await remind(5 * DAY + MINUTE)).toBe(1);
      expect(await remind(9 * DAY)).toBe(0);
      await flush();

      expect(await reminders(invitation.id)).toHaveLength(2);
      expect(mail.filter((sent) => sent.to === invitation.email)).toHaveLength(2);
    });

    it("sends one for the days a stopped scheduler missed, and none for a link about to end", async () => {
      const invitation = await invite();
      const ending = await invite({ expiryDays: 6 });
      expect(await remind(6 * DAY - MINUTE)).toBe(1);
      expect((await row(invitation.id)).reminderCount).toBe(2);
      expect(await reminders(invitation.id)).toHaveLength(1);
      expect(await reminders(ending.id)).toHaveLength(0);
    });

    it("counts again from a window the team reopened", async () => {
      const invitation = await invite();
      await remind(2 * DAY + MINUTE);
      await updateInvitation(ctx(), invitation.id, { rules: invitation.rules });
      expect((await row(invitation.id)).reminderCount).toBe(0);
    });

    it("leaves alone who answered, who got the link by hand and who has none configured", async () => {
      const answered = await invite();
      await sendNoTimesNote(invitationToken(answered.id, answered.tokenVersion), "Only evenings");
      await invite({}, { sendEmail: false });
      await invite({ reminderDays: [] });
      expect(await remind(5 * DAY)).toBe(0);
    });

    it("drops a queued reminder for a link revoked before it left", async () => {
      const invitation = await invite();
      mail.length = 0;
      expect(await remind(2 * DAY + MINUTE)).toBe(1);
      await revokeInvitation(ctx(), invitation.id);
      await flush();
      expect((await reminders(invitation.id))[0]!.status).toBe("cancelled");
      expect(mail).toHaveLength(0);
    });

    it("sends the candidate nothing when no time is left, and tells the team", async () => {
      const invitation = await invite({ horizonDays: 2 });
      mail.length = 0;
      // Nobody can be offered: the only interviewer is no longer a member.
      await db.execute(sql`update "member" set "status" = 'inactive' where "user_id" = ${ana}`);

      expect(await remind(2 * DAY + MINUTE)).toBe(0);
      expect(await remind(2 * DAY + 2 * MINUTE)).toBe(0);

      expect(await reminders(invitation.id)).toHaveLength(0);
      expect(await events("interview_invitation.times_needed")).toHaveLength(1);
      expect(await notices("interview.times_needed")).not.toHaveLength(0);
    });

    it("takes from every workspace in turn", async () => {
      const second = await other.addMember();
      await invite();
      await invite();
      await invite({}, { fixture: other, userId: second });
      await db.execute(sql`delete from "rate_limit_buckets" where "key" like 'portal:%' and "key" !~ '[0-9a-f]{8}-[0-9a-f]{4}-'`);
      // The sweep covers every workspace, those of suites running beside this
      // one included: one place for each, so the first one's second has none.
      const [{ workspaces }] = (await db.execute(
        sql`select count(distinct "workspace_id")::int as "workspaces" from "interview_invitations" where "status" = 'open'`,
      )) as unknown as [{ workspaces: number }];
      await remindUnbookedInvitations({ now: later(2 * DAY + MINUTE), limit: workspaces });
      const reminded = async (workspaceId: string) =>
        (await outbox("interview.invitation", workspaceId)).filter((entry) => (entry.payload as { reminder?: boolean }).reminder).length;
      expect(await reminded(other.workspaceId)).toBe(1);
      expect(await reminded(fx.workspaceId)).toBe(1);
    });
  });

  describe("expiry", () => {
    it("expires once, frees the holds and tells the sender", async () => {
      const invitation = await invite({}, { sendEmail: false });
      await db.insert(interviewHolds).values({ workspaceId: fx.workspaceId, invitationId: invitation.id, userId: ana, startsAt: later(DAY), endsAt: later(DAY + 3_600_000) });
      expect(await expireInvitations({ now: later(13 * DAY), only: only() })).toBe(0);

      const now = later(20 * DAY);
      const counts = await Promise.all([expireInvitations({ now, only: only() }), expireInvitations({ now, only: only() })]);

      expect(counts[0] + counts[1]).toBe(1);
      expect((await row(invitation.id)).status).toBe("expired");
      expect(await db.select().from(interviewHolds).where(eq(interviewHolds.invitationId, invitation.id))).toHaveLength(0);
      expect((await notices("interview.invitation_expired")).map((notice) => notice.userId)).toEqual([fx.userId]);
      expect(await events("interview_invitation.expired")).toHaveLength(1);
    });
  });

  describe("closed applications", () => {
    const sweep = () => cancelInterviewsAfterRejectionNotice(db, only());

    it("revokes the link and its holds at once when nothing is held back", async () => {
      const invitation = await invite({}, { sendEmail: false });
      await db.insert(interviewHolds).values({ workspaceId: fx.workspaceId, invitationId: invitation.id, userId: ana, startsAt: later(DAY), endsAt: later(DAY + 3_600_000) });
      await reject(invitation.applicationId);

      expect(await row(invitation.id)).toMatchObject({ status: "revoked", closeReason: "application_closed" });
      expect(await db.select().from(interviewHolds).where(eq(interviewHolds.invitationId, invitation.id))).toHaveLength(0);
      expect(await events("interview_invitation.revoked")).toHaveLength(1);
    });

    it("touches nothing while the rejection is held, and revokes once the candidate was told", async () => {
      const invitation = await invite();
      await reject(invitation.applicationId, 24);
      await sweep();
      await revokeLeftoverInvitations(only());
      expect((await row(invitation.id)).status).toBe("open");

      await db.execute(sql`update "activity_events" set "metadata" = "metadata" || jsonb_build_object('candidateNoticeAt', (now() - interval '10 minutes')::text)
        where "workspace_id" = ${fx.workspaceId} and "type" = 'application.rejected'`);
      await sweep();

      expect((await row(invitation.id)).status).toBe("revoked");
    });

    it("leaves a reopened application's link", async () => {
      const invitation = await invite({}, { sendEmail: false });
      await db.update(applications).set({ status: "withdrawn" }).where(eq(applications.id, invitation.applicationId));
      await revokeLeftoverInvitations({ workspaceId: other.workspaceId });
      expect((await row(invitation.id)).status).toBe("open");
      await revokeLeftoverInvitations(only());
      expect((await row(invitation.id)).status).toBe("revoked");
    });
  });

  describe("the email about other times", () => {
    async function asked() {
      const invitation = await invite({}, { sendEmail: false });
      await sendNoTimesNote(invitationToken(invitation.id, invitation.tokenVersion), "Only evenings", {
        now: later(-10 * MINUTE),
      });
      return invitation;
    }

    it("goes to the team when the notice stays unread, without the note", async () => {
      await asked();
      const queued = await outbox("interview.times.needed");
      expect(queued.length).toBeGreaterThan(0);
      expect(JSON.stringify(queued.map((entry) => entry.payload))).not.toContain("Only evenings");
      await flush();
      expect((await outbox("interview.times.needed")).every((entry) => entry.status === "sent")).toBe(true);
    });

    it("is dropped when the notice was read first", async () => {
      await asked();
      await db.update(notifications).set({ readAt: new Date() }).where(eq(notifications.workspaceId, fx.workspaceId));
      await flush();
      expect((await outbox("interview.times.needed")).every((entry) => entry.status === "cancelled")).toBe(true);
      expect(mail).toHaveLength(0);
    });

    it("waits five minutes", async () => {
      const invitation = await invite({}, { sendEmail: false });
      await sendNoTimesNote(invitationToken(invitation.id, invitation.tokenVersion), "Only evenings");
      await flush();
      expect((await outbox("interview.times.needed")).every((entry) => entry.status === "pending")).toBe(true);
    });
  });

  describe("after the candidate moves or cancels", () => {
    const OLD_LINK = "https://zoom.example.test/j/meeting-1";

    /** Booked with a Zoom meeting whose link the candidate was sent. */
    async function bookedWithZoom() {
      const invitation = await invite({}, { sendEmail: false });
      const interviewId = await book(invitation);
      await db.update(interviews).set({ zoomMeetingId: "meeting-1", meetLink: OLD_LINK }).where(eq(interviews.id, interviewId));
      await db.execute(sql`update "email_outbox" set "payload" = "payload" || jsonb_build_object('location', ${OLD_LINK}::text)
        where "workspace_id" = ${fx.workspaceId} and "kind" = 'interview.scheduled'`);
      mail.length = 0;
      return { invitation, interviewId };
    }
    const interviewRow = async (id: string) => (await db.select().from(interviews).where(eq(interviews.id, id)))[0]!;
    async function move(invitation: { id: string; tokenVersion: number }, interviewId: string) {
      const page = await loadPublicInvitation(invitationToken(invitation.id, invitation.tokenVersion));
      if (page.state !== "booked") throw new Error(`not booked: ${page.state}`);
      const outcome = await moveBooking({
        invitationId: invitation.id,
        tokenVersion: invitation.tokenVersion,
        interviewId,
        from: (await interviewRow(interviewId)).scheduledAt,
        to: new Date(page.change.slots.at(-1)!),
        timeZone: "Europe/Madrid",
        reason: null,
      });
      expect(outcome).toMatchObject({ status: "moved" });
    }
    const toCandidate = (email: string) => mail.filter((sent) => sent.to === email);

    it("finishes a move that died as a move: one update, one new meeting, no second confirmation", async () => {
      const { invitation, interviewId } = await bookedWithZoom();
      effects.broken = true;
      await move(invitation, interviewId);
      effects.broken = false;
      expect((await row(invitation.id)).effectsCompletedAt).toBeNull();

      const now = later(3 * MINUTE);
      await Promise.all([completeBookingEffects({ now, only: only() }), completeBookingEffects({ now, only: only() })]);
      await completeBookingEffects({ now: later(20 * MINUTE), only: only() });
      await flush();

      expect(zoom.replaced).toBe(1);
      expect(await outbox("interview.scheduled")).toHaveLength(1);
      expect(await outbox("interview.rescheduled")).toHaveLength(1);
      expect(toCandidate(invitation.email)).toHaveLength(1);
      expect((await row(invitation.id)).effectsCompletedAt).not.toBeNull();
      expect(await notices("interview.candidate_moved")).not.toHaveLength(0);
    });

    it("leaves a meeting already tried for the new time to the retry ledger", async () => {
      const { invitation, interviewId } = await bookedWithZoom();
      await move(invitation, interviewId);
      expect(zoom.replaced).toBe(1);
      const sent = mail.length;
      // Died after the providers and the emails, before saying so.
      await db.update(interviewInvitations).set({ effectsCompletedAt: null }).where(eq(interviewInvitations.id, invitation.id));

      expect(await completeBookingEffects({ now: later(3 * MINUTE), only: only() })).toMatchObject({ completed: 1 });
      await flush();

      expect(zoom.replaced).toBe(1);
      expect(mail).toHaveLength(sent);
    });

    it.each([-5_000, 5_000])("does not replace the meeting again when the clocks of Harly and the database differ (%i ms)", async (skew) => {
      const { invitation, interviewId } = await bookedWithZoom();
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + skew });
      try {
        await move(invitation, interviewId);
      } finally {
        vi.useRealTimers();
      }
      expect(zoom.replaced).toBe(1);
      await db.update(interviewInvitations).set({ effectsCompletedAt: null }).where(eq(interviewInvitations.id, invitation.id));

      expect(await completeBookingEffects({ now: later(3 * MINUTE), only: only() })).toMatchObject({ completed: 1 });
      expect(zoom.replaced).toBe(1);
    });

    it("starts a new round of reminders on a reopened link, and expires it again", async () => {
      const invitation = await invite();
      await expireInvitations({ now: later(20 * DAY), only: only() });
      await updateInvitation(ctx(), invitation.id, { rules: invitation.rules });
      const interviewId = await book(invitation);
      await db.update(interviewInvitations).set({ reminderCount: 2 }).where(eq(interviewInvitations.id, invitation.id));
      const { scheduledAt } = await interviewRow(interviewId);
      expect(
        await cancelBooking({ invitationId: invitation.id, tokenVersion: invitation.tokenVersion, interviewId, from: scheduledAt, reason: null }),
      ).toMatchObject({ status: "cancelled" });
      expect(await row(invitation.id)).toMatchObject({ status: "open", interviewId, reminderCount: 0 });

      expect(await remindUnbookedInvitations({ now: later(2 * DAY - MINUTE), only: only() })).toBe(0);
      expect(await remindUnbookedInvitations({ now: later(2 * DAY + MINUTE), only: only() })).toBe(1);
      expect(await expireInvitations({ now: later(13 * DAY), only: only() })).toBe(0);
      expect(await expireInvitations({ now: later(20 * DAY), only: only() })).toBe(1);

      expect((await row(invitation.id)).status).toBe("expired");
      expect(await notices("interview.invitation_expired")).toHaveLength(2);
    });

    /** A move whose meeting could not be replaced, then retried with the provider back. */
    async function retried(before: (applicationId: string) => Promise<unknown> = async () => {}) {
      const { invitation, interviewId } = await bookedWithZoom();
      zoom.fails = true;
      await move(invitation, interviewId);
      await flush();
      expect((await interviewRow(interviewId)).meetLink).toBe(OLD_LINK);
      await before(invitation.applicationId);
      zoom.fails = false;
      zoom.connected = true;
      mail.length = 0;
      const [sync] = await db
        .select()
        .from(interviewSyncs)
        .where(and(eq(interviewSyncs.interviewId, interviewId), eq(interviewSyncs.provider, "zoom")));
      const retry = () => retryInterviewSyncForWorkspace({ workspaceId: fx.workspaceId, syncId: sync!.id });
      const { success } = await retry();
      await retry();
      await flush();
      return { invitation, success, links: await outbox("interview.link.ready") };
    }

    it("sends the new link once when a retry replaces the meeting", async () => {
      const { invitation, success, links } = await retried();
      expect(success).toBe(true);
      expect(links).toHaveLength(1);
      expect((links[0]!.payload as { location: string }).location).not.toBe(OLD_LINK);
      expect(toCandidate(invitation.email)).toHaveLength(1);
    });

    it("treats a held rejection like an active application", async () => {
      const { invitation, success } = await retried((applicationId) => reject(applicationId, 24));
      expect(success).toBe(true);
      expect(toCandidate(invitation.email)).toHaveLength(1);
    });

    it("sends nothing about a link once the candidate has been told", async () => {
      const { invitation, success, links } = await retried((applicationId) => reject(applicationId));
      // The interview went with the decision, so there is no meeting to remake.
      expect(success).toBe(false);
      expect(links).toHaveLength(0);
      expect(toCandidate(invitation.email).filter((sent) => sent.subject.includes("link"))).toHaveLength(0);
    });
  });
});
