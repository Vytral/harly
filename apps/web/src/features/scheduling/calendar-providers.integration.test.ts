import { eq, like, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  calendarBusyCache,
  db,
  interviewInvitations,
  interviews,
  workspaceSettings,
  rateLimitBuckets,
  user,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { connectCalendars, fakeCalendars } from "@/test-support/fake-calendars";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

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

import { createInterview } from "@/features/interviews/lifecycle";
import { clearAccountCache } from "@/lib/calendar/accounts";
import { checkAvailability } from "@/lib/gcal/availability";

import { getAvailability, loadSlotPeople, saveAvailability } from "./availability";
import { bookInvitation } from "./booking";
import { createInvitation, previewSlots } from "./invitations";
import { invitationToken } from "./token";
import { loadPublicInvitation } from "./public";

const HOUR = 3_600_000;

describe.skipIf(!runPipelineIntegration).each(["google", "outlook"] as const)(
  "scheduling with %s calendars (database)",
  (provider) => {
    const fake = fakeCalendars();
    let fx: InterviewFixture;
    let ana: string;
    let anaEmail: string;

    const ctx = () => ({ workspaceId: fx.workspaceId, actorUserId: fx.userId });
    const rules = () => ({
      v: 1 as const,
      type: "technical",
      mode: "video",
      durationMins: 60,
      minNoticeMins: 24 * 60,
      horizonDays: 14,
      groups: [{ mode: "all", userIds: [ana] }],
    });
    const invite = async () => {
      const { applicationId } = await fx.addApplication({ stageId: fx.stages.interview!.id });
      const { invitation } = await createInvitation(ctx(), { applicationId, rules: rules(), sendEmail: false });
      const [row] = await db.select().from(interviewInvitations).where(eq(interviewInvitations.id, invitation.id));
      return { ...row!, token: invitationToken(row!.id, row!.tokenVersion) };
    };
    const firstSlot = async () => {
      const preview = await previewSlots(ctx(), { applicationId: fx.applicationId, rules: rules() });
      return new Date(preview.slots[0]!);
    };
    const preview = async () =>
      previewSlots(ctx(), { applicationId: fx.applicationId, rules: rules(), all: true });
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
          },
        )
      ).interview;
    const soon = () => new Date(Math.ceil(Date.now() / HOUR) * HOUR + 72 * HOUR);
    const block = (start: Date, mins = 60): [Date, Date] => [start, new Date(start.getTime() + mins * 60_000)];
    const freshCache = async () => {
      await clearAccountCache(fx.workspaceId, "google");
      await clearAccountCache(fx.workspaceId, "outlook");
    };

    beforeAll(async () => {
      fake.install();
      fx = await createInterviewFixture();
      session.workspaceId = fx.workspaceId;
      session.userId = fx.userId;
      ana = await fx.addMember();
      anaEmail = (await db.select().from(user).where(eq(user.id, ana)))[0]!.email;
    });
    beforeEach(async () => {
      fake.install();
      fake.reset();
      // Only ours: other suites share the table.
      await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.key, "calendar-backoff:%"));
      await db.delete(interviews).where(eq(interviews.workspaceId, fx.workspaceId));
      await db.delete(interviewInvitations).where(eq(interviewInvitations.workspaceId, fx.workspaceId));
      await connectCalendars(fx.workspaceId, {
        google: provider === "google",
        outlook: provider === "outlook",
        writeOutlook: provider === "outlook",
      });
      await freshCache();
      fake.busy.set(anaEmail, []);
    });
    afterEach(async () => {
      // Other suites' sweeps count the workspaces that have an open invitation.
      await db.delete(interviewInvitations).where(eq(interviewInvitations.workspaceId, fx.workspaceId));
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });
    afterAll(async () => {
      await fx.cleanup();
    });

    it("does not offer a time the interviewer's own calendar holds", async () => {
      const taken = await firstSlot();
      await freshCache();
      fake.busy.set(anaEmail, [block(taken)]);
      const after = await preview();
      expect(after.slots).not.toContain(taken.toISOString());
      expect(after.people[0]).toMatchObject({ calendar: "calendar" });

      const invitation = await invite();
      const page = await loadPublicInvitation(invitation.token);
      expect(page.state === "open" && page.slots).not.toContain(taken.toISOString());
      expect(
        await bookInvitation({
          invitationId: invitation.id,
          tokenVersion: invitation.tokenVersion,
          startsAt: taken,
          timeZone: "UTC",
        }),
      ).toEqual({ status: "taken" });
    });

    it.each([null, false])("offers exactly what it did before while the choice is %s", async (reads) => {
      const before = await preview();
      fake.busy.set(anaEmail, [block(new Date(before.slots[0]!))]);
      await db
        .update(workspaceSettings)
        .set({ readMemberCalendars: reads })
        .where(eq(workspaceSettings.organizationId, fx.workspaceId));
      await freshCache();
      const calls = fake.requests.length;
      expect((await preview()).slots).toEqual(before.slots);
      expect(fake.requests.length).toBe(calls);
      expect((await getAvailability(ctx(), ana)).workspaceReads).toBe(false);
    });

    it("lets each member refuse, and nobody do it for them", async () => {
      const mine = { workspaceId: fx.workspaceId, actorUserId: ana };
      const at = soon();
      fake.busy.set(anaEmail, [block(at)]);
      await checkAvailability({ timeMin: at, timeMax: new Date(at.getTime() + HOUR), interviewerId: ana });
      const cached = () => db.select().from(calendarBusyCache).where(eq(calendarBusyCache.userId, ana));
      expect(await cached()).toHaveLength(1);
      const save = async (who: typeof mine, checkExternal: boolean) => {
        const view = await getAvailability(who, ana);
        return saveAvailability(who, ana, { ...view.stored, version: view.version, checkExternal });
      };
      // A manager's save leaves the choice alone.
      expect((await save(ctx(), false)).stored.checkExternal).toBe(true);
      expect((await save(mine, false)).stored.checkExternal).toBe(false);
      expect(await cached()).toEqual([]);
      const calls = fake.requests.length;
      expect((await preview()).people[0]).toMatchObject({ notShared: true });
      expect(fake.requests.length).toBe(calls);
      expect((await getAvailability(ctx(), ana)).stored.checkExternal).toBe(false);
      await save(mine, true);
    });

    it("sees what was put on the calendar after the page was opened, at booking", async () => {
      const invitation = await invite();
      const slot = await firstSlot();
      fake.busy.set(anaEmail, [block(slot)]);
      // Older than the 30 seconds a booking accepts.
      await db
        .update(calendarBusyCache)
        .set({ fetchedAt: sql`${calendarBusyCache.fetchedAt} - interval '1 minute'` })
        .where(eq(calendarBusyCache.workspaceId, fx.workspaceId));
      expect(
        await bookInvitation({
          invitationId: invitation.id,
          tokenVersion: invitation.tokenVersion,
          startsAt: slot,
          timeZone: "UTC",
        }),
      ).toEqual({ status: "taken" });
    });

    it("warns manual scheduling, and says so when it cannot look", async () => {
      const at = soon();
      fake.busy.set(anaEmail, [block(at)]);
      const range = { timeMin: at, timeMax: new Date(at.getTime() + HOUR), interviewerId: ana };
      const busy = await checkAvailability(range);
      expect(busy.feedBusy).toEqual([
        { interviewerId: ana, start: at.toISOString(), end: range.timeMax.toISOString() },
      ]);
      expect(busy.feedUnchecked).toEqual([]);
      fake.busy.delete(anaEmail);
      await freshCache();
      expect((await checkAvailability(range)).feedUnchecked).toEqual([ana]);
      // Their manager and they see why times may be missing.
      expect((await getAvailability(ctx(), ana)).calendars).toEqual([{ source: provider, status: "unreadable" }]);
    });

    it("does not count an interview against itself when it is moved", async () => {
      const at = soon();
      const interview = await schedule(at);
      await freshCache();
      fake.busy.set(anaEmail, [block(at, 120)]);
      const window = { from: at, to: new Date(at.getTime() + 24 * HOUR) };
      const { people } = await loadSlotPeople({
        workspaceId: fx.workspaceId,
        userIds: [ana],
        window,
        excludeInterviewId: interview.id,
      });
      expect(people.get(ana)!.calendar).toMatchObject({
        status: "ok",
        busy: [{ start: new Date(at.getTime() + HOUR), end: new Date(at.getTime() + 2 * HOUR) }],
      });
      const check = await checkAvailability({
        timeMin: at,
        timeMax: new Date(at.getTime() + HOUR),
        interviewerId: ana,
        excludeInterviewId: interview.id,
      });
      expect(check.feedBusy).toEqual([]);
    });

  },
);
