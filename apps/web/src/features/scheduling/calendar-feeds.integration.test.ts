import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  auditLogs,
  calendarBusyCache,
  calendarFeeds,
  interviewerAvailability,
  db,
  interviewInvitations,
  interviews,
  member,
  notifications,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const logged = vi.hoisted(() => [] as unknown[]);

vi.mock("@/lib/logger", () => {
  const write = (...args: unknown[]) => void logged.push(args);
  const logger = { error: write, warn: write, info: write, debug: write, child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendWorkspaceEmail: async () => ({ messageId: "<fixture@example.test>", from: "team@example.test", text: "" }),
  getWorkspaceEmailSender: async () => ({
    send: async () => ({ messageId: "<fixture@example.test>", from: "team@example.test", text: "" }),
  }),
}));
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));

import { getFreeBusy, calendarCapabilities } from "@/lib/calendar/port";
import { cachedRange, pruneBusyCache, readFeeds, recordRead } from "@/lib/calendar/feeds";
import { checkAvailability } from "@/lib/gcal/availability";

import { getAvailability, loadSlotPeople } from "./availability";
import { bookInvitation } from "./booking";
import {
  checkCalendarFeed,
  getCalendarFeed,
  removeCalendarFeed,
  saveCalendarFeed,
  testCalendarFeed,
} from "./calendar-feeds";
import { createInvitation, previewSlots } from "./invitations";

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

const SECRET = "private-feed-token-5521";
const HOUR = 3_600_000;

const stamp = (date: Date) => date.toISOString().replace(/[-:]|\.\d{3}/g, "");
const calendar = (...blocks: Array<[Date, Date]>) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    ...blocks.flatMap(([start, end], index) => [
      "BEGIN:VEVENT",
      `UID:${index}@example.test`,
      `DTSTART:${stamp(start)}`,
      `DTEND:${stamp(end)}`,
      "SUMMARY:Confidential reorganisation",
      "ATTENDEE:mailto:someone@example.test",
      "LOCATION:Room 9",
      "END:VEVENT",
    ]),
    "END:VCALENDAR",
  ].join("\r\n");

describe.skipIf(!runPipelineIntegration)("calendar feeds (database)", () => {
  let server: Server;
  let base: string;
  let body = calendar();
  let status = 200;
  let etag: string | null = null;
  let delayMs = 0;
  const requests: Array<{ path: string; status: number }> = [];

  let fx: InterviewFixture;
  let other: InterviewFixture;
  let ana: string;
  let bo: string;

  const soon = new Date(Math.ceil(Date.now() / HOUR) * HOUR + 48 * HOUR);
  const later = (hours: number) => new Date(soon.getTime() + hours * HOUR);
  const url = () => `${base}/${SECRET}/basic.ics`;
  const ctx = (actorUserId = ana, workspaceId = fx.workspaceId) => ({ workspaceId, actorUserId });
  const read = (userIds = [ana], extra: Partial<Parameters<typeof readFeeds>[0]> = {}) =>
    readFeeds({ workspaceId: fx.workspaceId, userIds, from: soon, to: later(24), ...extra });
  const feedRow = async (userId = ana) =>
    (await db.select().from(calendarFeeds).where(eq(calendarFeeds.userId, userId)))[0];
  const cacheRow = async (userId = ana) =>
    (await db.select().from(calendarBusyCache).where(eq(calendarBusyCache.userId, userId)))[0];
  /** As if the last read happened `hours` ago. */
  async function age(hours: number, userId = ana) {
    const at = new Date(Date.now() - hours * HOUR);
    await db.update(calendarFeeds).set({ lastOkAt: at }).where(eq(calendarFeeds.userId, userId));
    await db
      .update(calendarBusyCache)
      .set({ fetchedAt: at, lastOkAt: at })
      .where(eq(calendarBusyCache.userId, userId));
  }
  const notices = () =>
    db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.workspaceId, fx.workspaceId),
          eq(notifications.type, "interview.calendar_unreadable"),
        ),
      );

  beforeAll(async () => {
    server = createServer((request, response) => {
      setTimeout(() => {
        const answered = etag && request.headers["if-none-match"] === etag ? 304 : status;
        requests.push({ path: request.url!, status: answered });
        response.writeHead(answered, etag ? { etag } : {});
        response.end(answered === 200 ? body : undefined);
      }, delayMs);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    other = await createInterviewFixture();
  });
  afterAll(async () => {
    server.close();
    await other?.cleanup();
    vi.unstubAllEnvs();
  });
  beforeEach(async () => {
    vi.stubEnv("HARLY_ALLOW_PRIVATE_CALENDAR_FEEDS", "true");
    vi.stubEnv("AI_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    fx = await createInterviewFixture();
    ana = await fx.addMember();
    bo = await fx.addMember();
    body = calendar([later(1), later(2)]);
    status = 200;
    etag = null;
    delayMs = 0;
    requests.length = 0;
    logged.length = 0;
    session.workspaceId = fx.workspaceId;
    session.userId = fx.userId;
    await db.execute(sql`delete from "rate_limit_buckets" where "key" like 'calendar-feed:%'`);
  });
  afterEach(async () => {
    await fx.cleanup();
  });

  describe("adding an address", () => {
    it("stores it encrypted, never gives it back and keeps only start and end", async () => {
      const saved = await saveCalendarFeed(ctx(), url());

      expect(saved.blocks).toBe(1);
      expect(saved.view).toEqual({
        supported: true,
        feed: { lastOkAt: expect.any(String), problem: null },
      });
      const everything = JSON.stringify([
        saved,
        await getCalendarFeed(ctx()),
        await feedRow(),
        await cacheRow(),
        await db.select().from(auditLogs).where(eq(auditLogs.workspaceId, fx.workspaceId)),
        logged,
      ]);
      expect(everything).not.toContain(SECRET);
      expect(everything).not.toMatch(/Confidential|someone@example|Room 9/);
      expect((await cacheRow())!.busy).toEqual([
        { start: later(1).toISOString(), end: later(2).toISOString() },
      ]);
    });

    it("tests without saving, and does not save what it cannot read", async () => {
      await expect(testCalendarFeed(ctx(), url())).resolves.toMatchObject({ blocks: 1 });
      expect(await feedRow()).toBeUndefined();

      body = "<html>Sign in</html>";
      await expect(saveCalendarFeed(ctx(), url())).rejects.toMatchObject({ code: "not_calendar" });
      status = 404;
      await expect(saveCalendarFeed(ctx(), url())).rejects.toMatchObject({ code: "rejected" });
      expect(await feedRow()).toBeUndefined();
      expect(JSON.stringify(logged)).not.toContain(SECRET);
    });

    it("limits how often an address can be tried", async () => {
      for (let index = 0; index < 10; index += 1) await testCalendarFeed(ctx(), url());
      await expect(testCalendarFeed(ctx(), url())).rejects.toMatchObject({ code: "rate_limited" });
    });

    it("is refused to outsiders, people without an interview role and suspended members", async () => {
      const viewer = await fx.addMember({ role: "viewer" });
      const suspended = await fx.addMember({ status: "suspended" });
      for (const actor of [viewer, suspended, other.userId, "nobody"]) {
        for (const attempt of [
          () => getCalendarFeed(ctx(actor)),
          () => saveCalendarFeed(ctx(actor), url()),
          () => testCalendarFeed(ctx(actor), url()),
          () => checkCalendarFeed(ctx(actor)),
          () => removeCalendarFeed(ctx(actor)),
        ]) {
          await expect(attempt()).rejects.toMatchObject({ code: "forbidden" });
        }
      }
      expect(requests).toEqual([]);
    });

    it("only ever reaches the caller's own feed, in their own workspace", async () => {
      await saveCalendarFeed(ctx(), url());

      expect((await getCalendarFeed(ctx(bo))).feed).toBeNull();
      await expect(checkCalendarFeed(ctx(bo))).rejects.toMatchObject({ code: "not_found" });
      await removeCalendarFeed(ctx(bo));
      // The owner of the workspace manages interviews, and still has only their own.
      await removeCalendarFeed(ctx(fx.userId));
      expect(await feedRow()).toBeDefined();

      const elsewhere = await readFeeds({
        workspaceId: other.workspaceId,
        userIds: [ana],
        from: soon,
        to: later(24),
      });
      expect(elsewhere.size).toBe(0);
      const [busy] = await getFreeBusy({
        workspaceId: other.workspaceId,
        subjects: [{ kind: "member", userId: ana }],
        from: soon,
        to: later(24),
      });
      expect(busy).toMatchObject({ status: "not_connected", busy: [] });
      expect((await calendarCapabilities(other.workspaceId)).busySources).toEqual(["harly"]);
      expect((await calendarCapabilities(fx.workspaceId)).busySources).toEqual(["harly", "ics_feed"]);
    });

    it("forgets the old address's blocks when it is replaced or removed", async () => {
      await saveCalendarFeed(ctx(), url());
      body = calendar([later(5), later(6)]);
      await saveCalendarFeed(ctx(), `${url()}?v=2`);
      expect((await cacheRow())!.busy).toEqual([
        { start: later(5).toISOString(), end: later(6).toISOString() },
      ]);
      await removeCalendarFeed(ctx());
      expect(await feedRow()).toBeUndefined();
      expect(await cacheRow()).toBeUndefined();
    });
  });

  describe("reading", () => {
    beforeEach(async () => {
      await saveCalendarFeed(ctx(), url());
      requests.length = 0;
    });

    it("downloads once within five minutes, however many times it is asked", async () => {
      for (let index = 0; index < 5; index += 1) await read();
      expect(requests).toEqual([]);
      await age(0.2);
      await Promise.all([read(), read(), read()]);
      expect(requests).toHaveLength(1);
    });

    it("asks for what changed and keeps the blocks of an unchanged file", async () => {
      etag = '"v1"';
      await age(0.2);
      await read();
      await age(0.2);
      const states = await read();
      expect(requests.map((request) => request.status)).toEqual([200, 304]);
      expect(states.get(ana)).toEqual({ status: "ok", busy: [{ start: later(1), end: later(2) }] });
    });

    it("stands in the last read for six hours, then is unknown and tells the owner once", async () => {
      status = 503;
      await age(1);
      const stale = await read();
      expect(stale.get(ana)).toEqual({ status: "stale", busy: [{ start: later(1), end: later(2) }] });
      expect(await notices()).toEqual([]);
      // The failure is remembered too.
      await read();
      expect(requests).toHaveLength(1);

      await age(7);
      for (let index = 0; index < 3; index += 1) {
        await db.update(calendarBusyCache).set({ fetchedAt: new Date(Date.now() - HOUR) });
        expect((await read()).get(ana)).toEqual({ status: "unreadable", wasReadable: true });
      }
      const told = await notices();
      expect(told.map((row) => row.userId)).toEqual([ana]);
      expect(JSON.stringify([told, await feedRow(), logged])).not.toContain(SECRET);
      expect((await feedRow())!.lastError).toBe("unreachable");
      expect((await getAvailability(ctx(), ana)).calendars).toEqual([
        { source: "ics_feed", status: "unreadable" },
      ]);

      // It works again, and a later outage is news again.
      status = 200;
      await age(7);
      expect((await read()).get(ana)).toMatchObject({ status: "ok" });
      status = 503;
      await age(8);
      await read();
      expect(await notices()).toHaveLength(2);
    });

    it("tells the owner once when two workers find the outage together", async () => {
      status = 503;
      await age(7);
      vi.resetModules();
      const second = await import("@/lib/calendar/feeds");
      delayMs = 50;
      await Promise.all([
        read(),
        second.readFeeds({ workspaceId: fx.workspaceId, userIds: [ana], from: soon, to: later(24) }),
      ]);
      expect(requests).toHaveLength(2);
      expect(await notices()).toHaveLength(1);
    });

    it("does not let a slow old read replace a newer one, or a removed address come back", async () => {
      const feed = (await feedRow())!;
      const range = cachedRange(new Date());
      const block = (hours: number) => ({ busy: [{ start: later(hours), end: later(hours + 1) }] });
      await recordRead({ feed, startedAt: new Date(), range, outcome: block(8) });
      await recordRead({ feed, startedAt: new Date(Date.now() - HOUR), range, outcome: block(3) });
      expect((await cacheRow())!.busy[0]!.start).toBe(later(8).toISOString());

      await saveCalendarFeed(ctx(), `${url()}?v=2`);
      await expect(
        recordRead({ feed, startedAt: new Date(Date.now() + HOUR), range, outcome: block(3) }),
      ).resolves.toBe(false);
      await removeCalendarFeed(ctx());
      await expect(recordRead({ feed, startedAt: new Date(), range, outcome: block(3) })).resolves.toBe(false);
      expect(await cacheRow()).toBeUndefined();
    });

    it("downloads nothing while a booking holds its locks", async () => {
      await age(1);
      await db.transaction(async (tx) => {
        const { people } = await loadSlotPeople({
          workspaceId: fx.workspaceId,
          userIds: [ana],
          window: { from: soon, to: later(24) },
          database: tx,
        });
        expect(people.get(ana)!.calendar).toMatchObject({ status: "stale" });
      });
      expect(requests).toEqual([]);
    });

    it("stops for a suspended member", async () => {
      await db.update(member).set({ status: "suspended" }).where(eq(member.userId, ana));
      await age(1);
      expect((await read()).size).toBe(0);
      expect(requests).toEqual([]);
    });

    it("drops cached blocks after a day", async () => {
      await age(25);
      expect(await pruneBusyCache()).toBeGreaterThan(0);
      expect(await cacheRow()).toBeUndefined();
      expect(await feedRow()).toBeDefined();
    });

    it("shows a scheduler busy or not checked, never what", async () => {
      const ask = () =>
        checkAvailability({ timeMin: soon, timeMax: later(3), interviewerIds: [ana, bo] });
      const busy = await ask();
      expect(busy.error).toBeUndefined();
      expect(busy.feedBusy).toEqual([
        { interviewerId: ana, start: later(1).toISOString(), end: later(2).toISOString() },
      ]);
      expect(busy.feedUnchecked).toEqual([]);
      status = 503;
      await age(7);
      expect((await ask()).feedUnchecked).toEqual([ana]);
    });
  });

  describe("booking against a busy feed", () => {
    const rules = () => ({
      v: 1 as const,
      type: "technical",
      mode: "video",
      durationMins: 60,
      minNoticeMins: 24 * 60,
      horizonDays: 14,
      groups: [{ mode: "all", userIds: [ana] }],
    });
    const owner = () => ctx(fx.userId);
    const preview = async () =>
      previewSlots(owner(), { applicationId: fx.applicationId, rules: rules(), all: true });
    const invite = async () => {
      const { invitation } = await createInvitation(owner(), {
        applicationId: fx.applicationId,
        rules: rules(),
        sendEmail: false,
      });
      const [row] = await db
        .select()
        .from(interviewInvitations)
        .where(eq(interviewInvitations.id, invitation.id));
      return row!;
    };
    const book = (invitation: { id: string; tokenVersion: number }, startsAt: Date) =>
      bookInvitation({
        invitationId: invitation.id,
        tokenVersion: invitation.tokenVersion,
        startsAt,
        timeZone: "Europe/Madrid",
      });
    const booked = () =>
      db.select().from(interviews).where(eq(interviews.workspaceId, fx.workspaceId));

    beforeEach(async () => {
      body = calendar();
    });

    it("offers no time that the feed shows busy", async () => {
      const free = (await preview()).slots;
      const taken = new Date(free[0]!);
      body = calendar([taken, new Date(taken.getTime() + HOUR)]);
      await saveCalendarFeed(ctx(), url());

      expect((await preview()).slots).not.toContain(free[0]);
    });

    it("still uses the feed of someone who refused the Google or Outlook check", async () => {
      const free = (await preview()).slots;
      const taken = new Date(free[0]!);
      body = calendar([taken, new Date(taken.getTime() + HOUR)]);
      await saveCalendarFeed(ctx(), url());
      await db
        .insert(interviewerAvailability)
        .values({ workspaceId: fx.workspaceId, userId: ana, checkExternal: false })
        .onConflictDoUpdate({
          target: [interviewerAvailability.workspaceId, interviewerAvailability.userId],
          set: { checkExternal: false },
        });

      expect((await preview()).slots).not.toContain(free[0]);
    });

    it("refuses a time that became busy after the page was opened", async () => {
      await saveCalendarFeed(ctx(), url());
      const invitation = await invite();
      const slot = new Date((await preview()).slots[0]!);

      body = calendar([slot, new Date(slot.getTime() + HOUR)]);
      await age(0.05);

      await expect(book(invitation, slot)).resolves.toEqual({ status: "taken" });
      expect(await booked()).toEqual([]);
      // Free times still book.
      const free = new Date((await preview()).slots[0]!);
      await expect(book(invitation, free)).resolves.toMatchObject({ status: "booked" });
    });

    it("holds the person back when a feed that used to answer has been silent too long", async () => {
      await saveCalendarFeed(ctx(), url());
      const invitation = await invite();
      const slot = new Date((await preview()).slots[0]!);
      status = 503;
      await age(7);

      expect((await preview()).count).toBe(0);
      await expect(book(invitation, slot)).resolves.toEqual({ status: "taken" });
      expect(await booked()).toEqual([]);
    });
  });
});
