import { randomUUID } from "node:crypto";

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  applicationStageHistory,
  applications,
  candidates,
  customRoles,
  db,
  domainEventOutbox,
  emailOutbox,
  interviewInvitations,
  interviewParticipants,
  interviewerAvailability,
  interviewerAvailabilityExceptions,
  interviews,
  jobs,
  member,
  notifications,
  workspaceSettings,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const sent = vi.hoisted(() => [] as Array<{ to: string; subject: string; attachments?: { filename: string }[] }>);

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/lib/email", async (importOriginal) => {
  const send = async (_workspaceId: string, options: (typeof sent)[number]) => {
    sent.push(options);
    return { messageId: `<${sent.length}-${Date.now()}@example.test>`, from: "Team <team@example.test>", text: "" };
  };
  return {
    ...(await importOriginal<typeof import("@/lib/email")>()),
    sendWorkspaceEmail: send,
    getWorkspaceEmailSender: async (workspaceId: string) => ({
      send: (options: (typeof sent)[number]) => send(workspaceId, options),
    }),
  };
});
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));

import { createInterview } from "@/features/interviews/lifecycle";
import { loadInterviewAttendeeEmails } from "@/features/interviews/participants";
import { listPortalInterviews } from "@/server/portal-applications";

import { SchedulingError } from "./access";
import { bookInvitation } from "./booking";
import {
  createInvitation,
  listInvitations,
  previewSlots,
  resendInvitation,
  revokeInvitation,
  updateInvitation,
} from "./invitations";
import { bookSlot, loadPublicInvitation, sendNoTimesNote } from "./public";
import { archiveTemplate, listTemplates, saveTemplate } from "./templates";
import { invitationToken } from "./token";

describe.skipIf(!runPipelineIntegration)("interview invitations and booking (database)", () => {
  let fx: InterviewFixture;
  let other: InterviewFixture;
  let ana: string;
  let bo: string;

  const ctx = () => ({ workspaceId: fx.workspaceId, actorUserId: fx.userId });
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

  async function invite(over: Record<string, unknown> = {}, applicationId?: string) {
    const application = applicationId
      ? applicationId
      : (await fx.addApplication({ stageId: fx.stages.interview!.id })).applicationId;
    const { invitation } = await createInvitation(ctx(), {
      applicationId: application,
      rules: rules(over),
      sendEmail: false,
    });
    const [row] = await db.select().from(interviewInvitations).where(eq(interviewInvitations.id, invitation.id));
    return { ...row!, token: invitationToken(row!.id, row!.tokenVersion) };
  }
  type Invite = Awaited<ReturnType<typeof invite>>;

  async function open(invitation: Invite) {
    const page = await loadPublicInvitation(invitation.token);
    if (page.state !== "open") throw new Error(`not open: ${page.state}`);
    return page;
  }
  const book = (invitation: Invite, startsAt: string) =>
    bookInvitation({
      invitationId: invitation.id,
      tokenVersion: invitation.tokenVersion,
      startsAt: new Date(startsAt),
      timeZone: "Europe/Madrid",
    });
  const booked = () =>
    db
      .select()
      .from(interviews)
      .where(and(eq(interviews.workspaceId, fx.workspaceId), eq(interviews.status, "scheduled")))
      .orderBy(asc(interviews.scheduledAt));
  const invitationRow = async (id: string) =>
    (await db.select().from(interviewInvitations).where(eq(interviewInvitations.id, id)))[0]!;
  const manual = async (startsAt: string, interviewerId = ana) => {
    const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.interview!.id });
    return createInterview(
      { workspaceId: fx.workspaceId, actorUserId: fx.userId, via: "dashboard" },
      {
        applicationId,
        candidateId,
        interviewerId,
        type: "screening",
        mode: "video",
        scheduledAt: new Date(startsAt),
        durationMins: 60,
      },
      { notifyCandidate: false },
    );
  };

  beforeAll(async () => {
    other = await createInterviewFixture();
  });
  afterAll(async () => {
    await other.cleanup();
  });
  beforeEach(async () => {
    sent.length = 0;
    fx = await createInterviewFixture();
    ana = await fx.addMember();
    bo = await fx.addMember();
    // Only the shared visitor's counters: the suites running beside this one are counting their own links.
    await db.execute(sql`delete from "rate_limit_buckets" where "key" like 'portal:schedule-%' and "key" !~ '[0-9a-f]{8}-[0-9a-f]{4}-'`);
  });
  afterEach(async () => {
    await fx.cleanup();
  });

  describe("two people at once", () => {
    it("gives one slot to exactly one of 20 candidates, and fresh times to the rest", async () => {
      const invitations: Invite[] = [];
      for (let index = 0; index < 20; index += 1) invitations.push(await invite());
      const slot = (await open(invitations[0]!)).slots[0]!;

      const outcomes = await Promise.all(invitations.map((invitation) => book(invitation, slot)));

      expect(outcomes.filter((outcome) => outcome.status === "booked")).toHaveLength(1);
      expect(outcomes.filter((outcome) => outcome.status === "taken")).toHaveLength(19);
      expect(await booked()).toHaveLength(1);
      const loser = invitations[outcomes.findIndex((outcome) => outcome.status === "taken")]!;
      expect((await open(loser)).slots).not.toContain(slot);
    });

    it("never makes two interviews from one link, whatever is pressed at once", async () => {
      const invitation = await invite();
      const [first, second] = (await open(invitation)).slots;

      const outcomes = await Promise.all(
        Array.from({ length: 12 }, (_, index) => book(invitation, index % 2 ? second! : first!)),
      );

      expect(outcomes.every((outcome) => outcome.status === "booked")).toBe(true);
      expect(outcomes.filter((outcome) => outcome.status === "booked" && !outcome.repeated)).toHaveLength(1);
      expect(await booked()).toHaveLength(1);
      const events = await db
        .select({ name: domainEventOutbox.eventName })
        .from(domainEventOutbox)
        .where(eq(domainEventOutbox.workspaceId, fx.workspaceId));
      expect(events.filter((event) => event.name === "interview_invitation.booked")).toHaveLength(1);
    });

    it("keeps a retry from booking or emailing twice", async () => {
      const invitation = await invite();
      const slot = (await open(invitation)).slots[0]!;
      expect((await bookSlot(invitation.token, { startsAt: slot, timeZone: "Europe/Madrid" })).status).toBe("booked");
      const mails = sent.length;

      expect((await bookSlot(invitation.token, { startsAt: slot, timeZone: "Europe/Madrid" })).status).toBe("booked");

      expect(await booked()).toHaveLength(1);
      expect(sent).toHaveLength(mails);
    });

    it("lets a manual booking and a self booking of the same panelist not both happen", async () => {
      // Several rounds: which side wins is up to the database.
      for (let round = 0; round < 6; round += 1) {
        const invitation = await invite();
        const slot = (await open(invitation)).slots[0]!;
        const [own, staff] = await Promise.allSettled([book(invitation, slot), manual(slot)]);
        const selfWon = own.status === "fulfilled" && own.value.status === "booked";
        const staffWon = staff.status === "fulfilled";
        expect([selfWon, staffWon].filter(Boolean)).toHaveLength(1);
        if (!selfWon) expect(own).toMatchObject({ status: "fulfilled", value: { status: "taken" } });
        if (!staffWon) expect(staff).toMatchObject({ reason: { code: "interviewer_conflict" } });
      }
    });

    it.each(["maxPerDay", "maxPerWeek"] as const)("holds %s when two times are booked at once", async (limit) => {
      await db.insert(interviewerAvailability).values({ workspaceId: fx.workspaceId, userId: ana, [limit]: 1 });
      const one = await invite();
      const two = await invite();
      const slots = (await open(one)).slots;
      // The first whole day: the notice can leave only the end of the one before.
      const first = slots.find((slot) => slot.slice(0, 10) > slots[0]!.slice(0, 10))!;
      // Two hours later on the same day, so only the limit stands between them.
      const second = slots.find(
        (slot) => Date.parse(slot) - Date.parse(first) >= 2 * 3_600_000 && slot.slice(0, 10) === first.slice(0, 10),
      )!;

      const outcomes = await Promise.all([book(one, first), book(two, second)]);

      expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(["booked", "taken"]);
      expect(await booked()).toHaveLength(1);
    });

    it("keeps one candidate from holding two interviews at the same time", async () => {
      const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.interview!.id });
      const job = await fx.addJob();
      const [second] = await db
        .insert(applications)
        .values({ workspaceId: fx.workspaceId, candidateId, jobId: job.jobId, currentStageId: job.stages.interview!.id })
        .returning();
      const one = await invite({}, applicationId);
      const two = await invite({ groups: [{ mode: "all", userIds: [bo] }] }, second!.id);
      const slot = (await open(one)).slots[0]!;

      const outcomes = await Promise.all([book(one, slot), book(two, slot)]);

      expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(["booked", "taken"]);
    });

    it("refuses a time whose availability changed between showing and choosing", async () => {
      const invitation = await invite();
      const slot = (await open(invitation)).slots[0]!;
      const day = slot.slice(0, 10);
      await db
        .insert(interviewerAvailabilityExceptions)
        .values({ workspaceId: fx.workspaceId, userId: ana, dateFrom: day, dateTo: day, kind: "off" });

      const result = await bookSlot(invitation.token, { startsAt: slot, timeZone: "Europe/Madrid" });

      expect(result).toMatchObject({ status: "taken" });
      expect(result.status === "taken" && result.slots.some((time) => time.startsWith(day))).toBe(false);
      expect(await booked()).toHaveLength(0);
    });

    it("refuses a time the rules never offered", async () => {
      const invitation = await invite();
      const slot = (await open(invitation)).slots[0]!;
      for (const startsAt of [
        new Date(Date.parse(slot) + 60_000).toISOString(),
        new Date(Date.now() + 3_600_000).toISOString(),
        new Date(Date.now() - 3_600_000).toISOString(),
        "not a time",
      ]) {
        expect(await bookSlot(invitation.token, { startsAt, timeZone: "UTC" })).toMatchObject({ status: "taken" });
      }
      expect(await booked()).toHaveLength(0);
    });
  });

  describe("what a booking makes", () => {
    it("creates the interview, confirms by email with a calendar file and tells the team", async () => {
      await db.insert(workspaceSettings).values({ organizationId: fx.workspaceId, timezone: "Europe/Madrid" }).onConflictDoNothing();
      const invitation = await invite({
        publicName: "Technical chat",
        location: "Room 4",
        candidateMessage: "Bring questions",
        bufferBeforeMins: 10,
        bufferAfterMins: 20,
        groups: [{ mode: "all", userIds: [ana], observerIds: [bo] }],
      });
      const slot = (await open(invitation)).slots[0]!;

      expect(await book(invitation, slot)).toEqual({ status: "booked", repeated: false });

      const [interview] = await booked();
      expect(interview).toMatchObject({
        applicationId: invitation.applicationId,
        interviewerId: ana,
        source: "self_booked",
        title: "Technical chat",
        location: "Room 4",
        candidateMessage: "Bring questions",
        notes: null,
        durationMins: 60,
        bufferBeforeMins: 10,
        bufferAfterMins: 20,
      });
      expect(interview!.scheduledAt.toISOString()).toBe(slot);
      const people = await db
        .select({ userId: interviewParticipants.userId, role: interviewParticipants.role })
        .from(interviewParticipants)
        .where(eq(interviewParticipants.interviewId, interview!.id));
      expect(people).toEqual(
        expect.arrayContaining([
          { userId: ana, role: "lead" },
          { userId: bo, role: "observer" },
        ]),
      );
      const row = await invitationRow(invitation.id);
      expect(row).toMatchObject({ status: "booked", interviewId: interview!.id, candidateTimeZone: "Europe/Madrid" });
      expect(row.effectsCompletedAt).not.toBeNull();
      const [candidate] = await db.select().from(candidates).where(eq(candidates.id, invitation.candidateId));
      const confirmation = sent.find((mail) => mail.to === candidate!.email)!;
      expect(confirmation.attachments?.[0]?.filename).toMatch(/\.ics$/);
      const notices = await db
        .select({ userId: notifications.userId, type: notifications.type })
        .from(notifications)
        .where(eq(notifications.workspaceId, fx.workspaceId));
      expect(notices).toEqual(
        expect.arrayContaining([
          { userId: ana, type: "interview.booked" },
          { userId: fx.userId, type: "interview.booked" },
        ]),
      );
    });

    it("balances a 'one of' group across bookings", async () => {
      const group = { groups: [{ mode: "one", userIds: [ana, bo] }] };
      const one = await invite(group);
      const two = await invite(group);
      await book(one, (await open(one)).slots[0]!);
      await book(two, (await open(two)).slots.at(-1)!);

      expect((await booked()).map((interview) => interview.interviewerId).sort()).toEqual([ana, bo].sort());
    });

    it("keeps hidden interviewer names off the page, the portal and the guest list", async () => {
      const invitation = await invite({ showInterviewerNames: false });
      const page = await open(invitation);
      expect(page.header.interviewers).toEqual([]);
      await book(invitation, page.slots[0]!);

      const after = await loadPublicInvitation(invitation.token);
      expect(after.state === "booked" && after.header.interviewers).toEqual([]);
      const [interview] = await booked();
      const portal = await listPortalInterviews({
        workspaceId: fx.workspaceId,
        candidateId: invitation.candidateId,
        applicationIds: [invitation.applicationId],
        showHiringTeam: true,
      });
      expect(portal.map((entry) => entry.interviewerName)).toEqual([null]);
      expect(
        await loadInterviewAttendeeEmails({
          workspaceId: fx.workspaceId,
          interviewId: interview!.id,
          candidateEmail: "casey@example.test",
        }),
      ).not.toContain("casey@example.test");
    });

    it("says nothing about why a time is missing or who else is involved", async () => {
      const busy = (await open(await invite())).slots[0]!;
      await manual(busy);
      const page = await open(await invite());

      expect(Object.keys(page).sort()).toEqual(["header", "slots", "state"]);
      expect(Object.keys(page.header).sort()).toEqual(
        ["companyName", "durationMins", "interviewName", "interviewers", "jobTitle", "logoUrl", "message", "mode", "type"],
      );
      expect(page.slots).not.toContain(busy);
      expect(page.slots.every((slot) => typeof slot === "string")).toBe(true);
    });
  });

  describe("links that no longer work", () => {
    const closed = { state: "closed" };

    async function expectDead(invitation: Invite, token = invitation.token) {
      expect(await loadPublicInvitation(token)).toEqual(closed);
      const startsAt = new Date(Date.now() + 3 * 86_400_000).toISOString();
      expect(await bookSlot(token, { startsAt, timeZone: "UTC" })).toEqual({ status: "closed" });
      expect(await sendNoTimesNote(token, "hello")).toEqual({ status: "closed" });
      expect((await invitationRow(invitation.id)).candidateNote).toBeNull();
    }

    it.each([
      ["a withdrawn application", (i: Invite) => db.update(applications).set({ status: "withdrawn" }).where(eq(applications.id, i.applicationId))],
      ["a hired application", (i: Invite) => db.update(applications).set({ status: "hired" }).where(eq(applications.id, i.applicationId))],
      ["a rejection already told", (i: Invite) => db.update(applications).set({ status: "rejected" }).where(eq(applications.id, i.applicationId))],
      ["a closed job", (i: Invite) => db.update(jobs).set({ status: "closed" }).where(eq(jobs.id, i.jobId))],
      ["a deleted job", (i: Invite) => db.update(jobs).set({ deletedAt: new Date() }).where(eq(jobs.id, i.jobId))],
      ["a deleted candidate", (i: Invite) => db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, i.candidateId))],
      ["an anonymized candidate", (i: Invite) => db.update(candidates).set({ anonymizedAt: new Date() }).where(eq(candidates.id, i.candidateId))],
      ["a revoked invitation", (i: Invite) => revokeInvitation(ctx(), i.id)],
    ] as const)("answers %s with the same neutral text", async (_, change) => {
      const invitation = await invite();
      await change(invitation);
      await expectDead(invitation);
      expect(await booked()).toHaveLength(0);
    });

    it("treats a tampered, truncated, foreign or unknown token alike", async () => {
      const invitation = await invite();
      for (const token of [
        `${invitation.id}.${"A".repeat(43)}`,
        invitation.id,
        `${randomUUID()}.${invitation.token.split(".")[1]}`,
        invitationToken(invitation.id, invitation.tokenVersion + 1),
        "nonsense",
      ]) {
        await expectDead(invitation, token);
      }
    });

    it("says an expired link expired, and lets the candidate ask for a new one once", async () => {
      const invitation = await invite();
      await db
        .update(interviewInvitations)
        .set({ expiresAt: new Date(Date.now() - 1_000) })
        .where(eq(interviewInvitations.id, invitation.id));

      expect((await loadPublicInvitation(invitation.token)).state).toBe("expired");
      expect(await bookSlot(invitation.token, { startsAt: new Date().toISOString(), timeZone: "UTC" })).toEqual({ status: "expired" });
      expect(await sendNoTimesNote(invitation.token, "")).toEqual({ status: "sent" });
      expect(await sendNoTimesNote(invitation.token, "")).toEqual({ status: "sent" });

      const events = await db
        .select({ name: domainEventOutbox.eventName })
        .from(domainEventOutbox)
        .where(eq(domainEventOutbox.workspaceId, fx.workspaceId));
      expect(events.filter((event) => event.name === "interview_invitation.times_needed")).toHaveLength(1);
    });

    it("changes nothing when a link is only read, as a mail scanner does", async () => {
      const invitation = await invite();
      const before = await invitationRow(invitation.id);
      const events = async () =>
        (await db.select().from(domainEventOutbox).where(eq(domainEventOutbox.workspaceId, fx.workspaceId))).length;
      const count = await events();

      for (let read = 0; read < 3; read += 1) await loadPublicInvitation(invitation.token);

      expect(await invitationRow(invitation.id)).toEqual(before);
      expect(await events()).toBe(count);
      expect(await booked()).toHaveLength(0);
      expect(sent).toHaveLength(0);
    });

    it("limits how often a link can be pressed", async () => {
      const invitation = await invite();
      const statuses: string[] = [];
      for (let attempt = 0; attempt < 11; attempt += 1) {
        statuses.push((await sendNoTimesNote(invitation.token, "later")).status);
      }
      expect(statuses.slice(0, 10).every((status) => status === "sent")).toBe(true);
      expect(statuses[10]).toBe("rate_limited");
    });
  });

  describe("a rejection that is being held", () => {
    async function hold(invitation: Invite) {
      const { transitionApplications } = await import("@/features/applications/transitions");
      const { allowAllActor } = await import("@/test-support/transition-actor");
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor: allowAllActor(fx.userId),
        applicationIds: [invitation.applicationId],
        transition: { kind: "reject", rejection: { reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours: 24 } },
      });
    }

    it("still books, warns the team, and leaves the interview to the sweep", async () => {
      const invitation = await invite();
      const slot = (await open(invitation)).slots.at(-1)!;
      await hold(invitation);

      expect((await open(invitation)).slots).toContain(slot);
      expect(await book(invitation, slot)).toEqual({ status: "booked", repeated: false });

      expect(await booked()).toHaveLength(1);
      const notices = await db
        .select({ metadata: notifications.metadata })
        .from(notifications)
        .where(and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.type, "interview.booked")));
      expect(notices.length).toBeGreaterThan(0);
      expect(notices.every((notice) => (notice.metadata as { copy: { key: string } }).copy.key === "interviewBookedRejectionPending")).toBe(true);
      const [listed] = await listInvitations(ctx(), { applicationId: invitation.applicationId });
      expect(listed!.state).toBe("booked");
    });

    it("shows the team that the invitation waits, and lets no new one be sent", async () => {
      const invitation = await invite();
      await hold(invitation);

      const [listed] = await listInvitations(ctx(), { applicationId: invitation.applicationId });
      expect(listed!.state).toBe("on_hold");
      await expect(resendInvitation(ctx(), invitation.id)).rejects.toMatchObject({ code: "application_closed" });
    });
  });

  describe("what the team does", () => {
    it("is told that the person moved since the invitation, and that the job closed", async () => {
      const invitation = await invite();
      const flags = async () => {
        const [listed] = await listInvitations(ctx(), { applicationId: invitation.applicationId });
        return { moved: listed!.movedSinceInvited, closed: listed!.jobClosed };
      };
      expect(await flags()).toEqual({ moved: false, closed: false });

      await db.insert(applicationStageHistory).values({
        workspaceId: fx.workspaceId,
        applicationId: invitation.applicationId,
        fromStageId: fx.stages.interview!.id,
        toStageId: fx.stages.offer!.id,
        createdAt: new Date(Date.now() + 1000),
      });
      expect(await flags()).toEqual({ moved: true, closed: false });

      await db.update(jobs).set({ status: "closed" }).where(eq(jobs.id, invitation.jobId));
      try {
        expect(await flags()).toEqual({ moved: true, closed: true });
      } finally {
        await db.update(jobs).set({ status: "open" }).where(eq(jobs.id, invitation.jobId));
      }
    });

    it("makes one invitation however often it is created at once, and emails it once", async () => {
      const results = await Promise.all(
        Array.from({ length: 8 }, () => createInvitation(ctx(), { applicationId: fx.applicationId, rules: rules() })),
      );

      expect(results.filter((result) => result.created)).toHaveLength(1);
      expect(new Set(results.map((result) => result.invitation.id)).size).toBe(1);
      const queued = await db
        .select()
        .from(emailOutbox)
        .where(and(eq(emailOutbox.workspaceId, fx.workspaceId), eq(emailOutbox.kind, "interview.invitation")));
      expect(queued).toHaveLength(1);
      // The link is signed at delivery, so the queue cannot be used to book.
      expect(JSON.stringify(queued[0]!.payload)).not.toContain("/schedule/");
      expect(sent).toHaveLength(1);
    });

    it("resends once per minute, keeps the link through a change, and kills it on revoke", async () => {
      const invitation = await invite();
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-05-03T10:00:10Z") });
      try {
        await db
          .update(interviewInvitations)
          .set({ expiresAt: new Date("2027-05-20T00:00:00Z") })
          .where(eq(interviewInvitations.id, invitation.id));
        await resendInvitation(ctx(), invitation.id);
        await resendInvitation(ctx(), invitation.id);
        expect(sent).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }

      const changed = await updateInvitation(ctx(), invitation.id, { rules: rules({ durationMins: 30 }) });
      expect(changed.invitation.bookingUrl).toContain(invitation.token);
      expect((await open(invitation)).header.durationMins).toBe(30);

      const revoked = await revokeInvitation(ctx(), invitation.id);
      expect(revoked).toMatchObject({ state: "revoked", bookingUrl: null });
      await expect(revokeInvitation(ctx(), invitation.id)).resolves.toMatchObject({ state: "revoked" });
      await expect(updateInvitation(ctx(), invitation.id, { rules: rules() })).rejects.toMatchObject({ code: "not_open" });
    });

    it("previews the times and says why there are none", async () => {
      const preview = await previewSlots(ctx(), { applicationId: fx.applicationId, rules: rules() });
      expect(preview.count).toBeGreaterThan(0);
      expect(preview.people).toEqual([expect.objectContaining({ userId: ana, calendar: "harly_only_not_connected", usingDefaultHours: true })]);

      await db.insert(interviewerAvailabilityExceptions).values({
        workspaceId: fx.workspaceId,
        userId: ana,
        dateFrom: "2000-01-01",
        dateTo: "2100-01-01",
        kind: "off",
      });
      const none = await previewSlots(ctx(), { applicationId: fx.applicationId, rules: rules() });
      expect(none).toMatchObject({ count: 0, reason: "people_unavailable", people: [{ reason: "no_hours" }] });
    });

    it("offers only the chosen times when the team picks them", async () => {
      const all = (await open(await invite())).slots;
      const { invitation } = await createInvitation(ctx(), {
        applicationId: (await fx.addApplication({ stageId: fx.stages.interview!.id })).applicationId,
        rules: rules(),
        offeredSlots: [{ start: all[2]!, end: all[2]! }],
        sendEmail: false,
      });
      const page = await loadPublicInvitation(invitation.bookingUrl!.split("/schedule/")[1]!);
      expect(page.state === "open" && page.slots).toEqual([all[2]]);
    });

    it("refuses members without the permission, other workspaces and other jobs", async () => {
      const invitation = await invite();
      const panelist = { workspaceId: fx.workspaceId, actorUserId: ana };
      const foreign = { workspaceId: other.workspaceId, actorUserId: other.userId };
      for (const call of [
        () => createInvitation(panelist, { applicationId: fx.applicationId, rules: rules() }),
        () => listInvitations(panelist),
        () => revokeInvitation(panelist, invitation.id),
        () => resendInvitation(panelist, invitation.id),
        () => previewSlots(panelist, { applicationId: fx.applicationId, rules: rules() }),
        () => listTemplates(panelist),
      ]) {
        await expect(call()).rejects.toMatchObject({ code: "forbidden" });
      }
      for (const call of [
        () => createInvitation(foreign, { applicationId: fx.applicationId, rules: rules() }),
        () => revokeInvitation(foreign, invitation.id),
        () => resendInvitation(foreign, invitation.id),
        () => updateInvitation(foreign, invitation.id, { rules: rules() }),
        () => previewSlots(foreign, { applicationId: fx.applicationId, rules: rules() }),
      ]) {
        await expect(call()).rejects.toBeInstanceOf(SchedulingError);
      }
      expect(await listInvitations(foreign)).toEqual([]);
      // A stranger on the panel is refused too.
      await expect(
        createInvitation(ctx(), { applicationId: fx.applicationId, rules: rules({ groups: [{ mode: "all", userIds: [other.userId] }] }) }),
      ).rejects.toMatchObject({ code: "invalid_people" });

      // A recruiter limited to jobs they are assigned to sees none of another job's.
      const recruiter = await fx.addMember({ role: "recruiter" });
      await db.insert(customRoles).values({
        workspaceId: fx.workspaceId,
        key: "assigned-recruiter",
        name: "Assigned recruiter",
        permissions: ["interviews:manage"],
        scope: { jobAccess: "assigned" },
      });
      await db.update(member).set({ role: "assigned-recruiter" }).where(and(eq(member.organizationId, fx.workspaceId), eq(member.userId, recruiter)));
      const limited = { workspaceId: fx.workspaceId, actorUserId: recruiter };
      expect(await listInvitations(limited)).toEqual([]);
      await expect(revokeInvitation(limited, invitation.id)).rejects.toMatchObject({ code: "not_found" });
      await expect(createInvitation(limited, { applicationId: fx.applicationId, rules: rules() })).rejects.toMatchObject({ code: "not_found" });
    });

    it("keeps interview types per workspace and leaves sent links alone when one changes", async () => {
      const template = await saveTemplate(ctx(), { name: "Tech round", publicName: "Technical chat", rules: rules() });
      const { invitation } = await createInvitation(ctx(), { applicationId: fx.applicationId, templateId: template.id, sendEmail: false });
      expect(invitation.rules).toMatchObject({ publicName: "Technical chat", durationMins: 60 });

      await saveTemplate(ctx(), { id: template.id, name: "Tech round", rules: rules({ durationMins: 30 }) });
      const [after] = await listInvitations(ctx(), { applicationId: fx.applicationId });
      expect(after!.rules.durationMins).toBe(60);

      const foreign = { workspaceId: other.workspaceId, actorUserId: other.userId };
      await expect(archiveTemplate(foreign, template.id)).rejects.toMatchObject({ code: "not_found" });
      await archiveTemplate(ctx(), template.id);
      expect(await listTemplates(ctx())).toEqual([]);
      await db.delete(interviewInvitations).where(inArray(interviewInvitations.id, [invitation.id]));
    });
  });
});
