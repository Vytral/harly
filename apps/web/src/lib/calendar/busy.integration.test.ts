import { and, eq, like } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  calendarBusyCache,
  db,
  interviewerAvailability,
  notifications,
  workspaceSettings,
  member,
  rateLimitBuckets,
  user,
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

import { clearAccountCache, readAccountCalendars } from "./accounts";
import { pruneBusyCache } from "./feeds";
import { calendarCapabilities, getFreeBusy } from "./port";

const HOUR = 3_600_000;

describe.skipIf(!runPipelineIntegration).each(["google", "outlook"] as const)(
  "calendar free/busy with %s",
  (provider) => {
    const fake = fakeCalendars();
    let fx: InterviewFixture;
    let other: InterviewFixture;
    let ana: string;
    let bo: string;
    let emails: Record<string, string>;

    const start = new Date(Math.ceil(Date.now() / HOUR) * HOUR + 72 * HOUR);
    const at = (hours: number) => new Date(start.getTime() + hours * HOUR);
    const connect = () =>
      connectCalendars(fx.workspaceId, {
        google: provider === "google",
        outlook: provider === "outlook",
        writeOutlook: provider === "outlook",
      });

    const busyOf = (userIds: string[]) =>
      getFreeBusy({
        workspaceId: fx.workspaceId,
        subjects: userIds.map((userId) => ({ kind: "member" as const, userId })),
        from: at(-1),
        to: at(24),
      });
    const calls = (path: RegExp) => fake.requests.filter((r) => path.test(r.path)).length;
    const refuse = (userId: string) =>
      db.insert(interviewerAvailability).values({ workspaceId: fx.workspaceId, userId, checkExternal: false });
    const agreeAgain = (userId: string) =>
      db.delete(interviewerAvailability).where(eq(interviewerAvailability.userId, userId));
    const cacheOfWorkspace = () =>
      db.select().from(calendarBusyCache).where(eq(calendarBusyCache.workspaceId, fx.workspaceId));
    const freeBusyCalls = () => calls(/freeBusy|getSchedule/);
    /** As if the last read happened `hours` ago. */
    const age = async (hours: number) =>
      db
        .update(calendarBusyCache)
        .set({ fetchedAt: new Date(Date.now() - hours * HOUR), lastOkAt: new Date(Date.now() - hours * HOUR) })
        .where(eq(calendarBusyCache.workspaceId, fx.workspaceId));

    beforeAll(async () => {
      fake.install();
      fx = await createInterviewFixture();
      other = await createInterviewFixture();
      ana = await fx.addMember();
      bo = await fx.addMember();
      const rows = await db.select().from(user);
      emails = Object.fromEntries(rows.map((row) => [row.id, row.email]));
    });
    beforeEach(async () => {
      fake.install();
      fake.reset();
      logged.length = 0;
      await connect();
      await clearAccountCache(fx.workspaceId, "google");
      await clearAccountCache(fx.workspaceId, "outlook");
      // Only ours: other suites share the table.
      await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.key, "calendar-backoff:%"));
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });
    afterAll(async () => {
      await fx.cleanup();
      await other.cleanup();
    });

    it("gives each person's busy time, and never calls an unreadable calendar free", async () => {
      fake.busy.set(emails[ana]!, [[at(1), at(2)]]);
      const [first, second] = await busyOf([ana, bo]);
      expect(first).toMatchObject({ status: "ok", busy: [{ start: at(1), end: at(2) }] });
      expect(second).toMatchObject({ status: "unreadable", wasReadable: false, busy: [] });
      // Start and end only.
      const cache = await db.select().from(calendarBusyCache).where(eq(calendarBusyCache.workspaceId, fx.workspaceId));
      expect(JSON.stringify(cache)).not.toContain("Confidential");
      expect(cache.find((row) => row.userId === ana)!.busy).toEqual([
        { start: at(1).toISOString(), end: at(2).toISOString() },
      ]);
    });

    it("asks once for everyone and then answers from the cache", async () => {
      fake.busy.set(emails[ana]!, []);
      fake.busy.set(emails[bo]!, []);
      await busyOf([ana, bo]);
      const made = freeBusyCalls();
      // One batch per stretch of the cached range, not one per person.
      expect(made).toBeLessThanOrEqual(3);
      await busyOf([ana, bo]);
      expect(freeBusyCalls()).toBe(made);
    });

    it("stands on the last good read for 6 hours, then says it no longer knows", async () => {
      fake.busy.set(emails[ana]!, [[at(1), at(2)]]);
      await busyOf([ana]);
      await age(1);
      fake.state.fail = { status: 500 };
      expect((await busyOf([ana]))[0]).toMatchObject({ status: "stale", busy: [{ start: at(1), end: at(2) }] });
      await age(7);
      expect((await busyOf([ana]))[0]).toMatchObject({ status: "unreadable", wasReadable: true, busy: [] });
      // The daily cleanup drops the times and keeps that it was readable.
      await age(30);
      await pruneBusyCache();
      const [row] = await db.select().from(calendarBusyCache).where(eq(calendarBusyCache.userId, ana));
      expect(row!.busy).toEqual([]);
      expect((await busyOf([ana]))[0]).toMatchObject({ status: "unreadable", wasReadable: true });
    });

    it("leaves a provider that throttles alone until it says", async () => {
      fake.busy.set(emails[ana]!, []);
      fake.state.fail = { status: 429, retryAfter: "120" };
      expect((await busyOf([ana]))[0]!.status).toBe("unreadable");
      const made = fake.requests.length;
      fake.state.fail = null;
      await db.delete(calendarBusyCache).where(eq(calendarBusyCache.workspaceId, fx.workspaceId));
      expect((await busyOf([ana]))[0]!.status).toBe("unreadable");
      expect(fake.requests.length).toBe(made);
    });

    it("asks nothing about a suspended member or another workspace's", async () => {
      await db
        .update(member)
        .set({ status: "suspended" })
        .where(and(eq(member.organizationId, fx.workspaceId), eq(member.userId, bo)));
      const outsider = await other.addMember();
      try {
        const results = await busyOf([bo, outsider]);
        expect(results.map((r) => r.status)).toEqual(["not_connected", "not_connected"]);
        expect(freeBusyCalls()).toBe(0);
        expect(
          await readAccountCalendars({ workspaceId: other.workspaceId, userIds: [ana], from: at(0), to: at(1) }),
        ).toEqual(new Map());
      } finally {
        await db
          .update(member)
          .set({ status: "active" })
          .where(and(eq(member.organizationId, fx.workspaceId), eq(member.userId, bo)));
      }
    });

    it("downloads nothing when told to use the cache", async () => {
      fake.busy.set(emails[ana]!, [[at(1), at(2)]]);
      const read = () =>
        readAccountCalendars({ workspaceId: fx.workspaceId, userIds: [ana], from: at(0), to: at(24), cached: db });
      expect((await read()).get(ana)).toEqual([
        { source: provider, status: "unreadable", wasReadable: false },
      ]);
      await busyOf([ana]);
      const made = fake.requests.length;
      expect((await read()).get(ana)![0]).toMatchObject({ status: "ok", busy: [{ start: at(1), end: at(2) }] });
      expect(fake.requests.length).toBe(made);
    });

    it.each([null, false])("asks nobody and keeps nothing while the workspace choice is %s", async (reads) => {
      fake.busy.set(emails[ana]!, [[at(1), at(2)]]);
      await connectCalendars(fx.workspaceId, {
        google: provider === "google",
        outlook: provider === "outlook",
        reads,
      });
      expect((await busyOf([ana]))[0]).toMatchObject({ status: "not_connected", busy: [] });
      expect(fake.requests).toEqual([]);
      expect(await cacheOfWorkspace()).toEqual([]);
    });

    it("never names to the provider someone who refused, among others who did not", async () => {
      fake.busy.set(emails[ana]!, []);
      fake.busy.set(emails[bo]!, [[at(1), at(2)]]);
      await refuse(bo);
      try {
        const [first, second] = await busyOf([ana, bo]);
        expect(first!.status).toBe("ok");
        expect(second).toMatchObject({ status: "not_connected", busy: [] });
        expect(freeBusyCalls()).toBeGreaterThan(0);
        expect(JSON.stringify(fake.requests)).not.toContain(emails[bo]);
        expect((await cacheOfWorkspace()).map((row) => row.userId)).toEqual([ana]);
        expect(await db.select().from(notifications).where(eq(notifications.userId, bo))).toEqual([]);
      } finally {
        await agreeAgain(bo);
      }
    });

    it.each(["the person refuses", "reading is turned off"])(
      "keeps nothing of a read that was under way when %s",
      async (change) => {
        fake.busy.set(emails[ana]!, [[at(1), at(2)]]);
        fake.state.before = async () => {
          fake.state.before = null;
          if (change === "the person refuses") await refuse(ana);
          else {
            await db
              .update(workspaceSettings)
              .set({ readMemberCalendars: false })
              .where(eq(workspaceSettings.organizationId, fx.workspaceId));
          }
        };
        try {
          expect((await busyOf([ana]))[0]!.status).toBe("not_connected");
          expect(await cacheOfWorkspace()).toEqual([]);
        } finally {
          await agreeAgain(ana);
        }
      },
    );

    it("names its busy source", async () => {
      expect((await calendarCapabilities(fx.workspaceId)).busySources).toEqual(["harly", provider]);
      expect((await calendarCapabilities(other.workspaceId)).busySources).toEqual(["harly"]);
    });
  },
);

describe.skipIf(!runPipelineIntegration)("calendar free/busy, Outlook account", () => {
  const fake = fakeCalendars();
  let fx: InterviewFixture;
  let lead: string;
  let email: string;
  const start = new Date(Math.ceil(Date.now() / HOUR) * HOUR + 72 * HOUR);
  const at = (hours: number) => new Date(start.getTime() + hours * HOUR);

  beforeAll(async () => {
    fx = await createInterviewFixture();
    lead = await fx.addMember();
    email = (await db.select().from(user).where(eq(user.id, lead)))[0]!.email;
  });
  beforeEach(async () => {
    fake.install();
    fake.reset();
    // Only ours: other suites share the table.
      await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.key, "calendar-backoff:%"));
    await connectCalendars(fx.workspaceId, { outlook: true, writeOutlook: true });
    await clearAccountCache(fx.workspaceId, "outlook");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    await fx.cleanup();
  });

  it("reads only its own calendar with a personal account", async () => {
    fake.state.accountKind = "personal";
    fake.busy.set(email, [[at(1), at(2)]]);
    const colleague = await fx.addMember();
    await connectCalendars(fx.workspaceId, { outlook: true, accountEmail: email });
    const results = await getFreeBusy({
      workspaceId: fx.workspaceId,
      subjects: [lead, colleague].map((userId) => ({ kind: "member" as const, userId })),
      from: at(0),
      to: at(24),
    });
    expect(results.map((r) => r.status)).toEqual(["ok", "not_connected"]);
    // Tentative counts as busy.
    expect(results[0]!.busy).toEqual([{ start: at(1), end: at(2) }]);
    expect(fake.requests.some((r) => r.path.includes("getSchedule"))).toBe(false);
  });

  it("keeps a free entry and daylight saving out of the way", async () => {
    // The night Europe leaves summer time: the instants are kept as they are.
    const before = new Date("2031-10-26T00:30:00.000Z");
    const after = new Date("2031-10-26T01:30:00.000Z");
    fake.busy.set(email, [[before, after]]);
    const [result] = await getFreeBusy({
      workspaceId: fx.workspaceId,
      subjects: [{ kind: "member", userId: lead }],
      from: new Date("2031-10-25T00:00:00.000Z"),
      to: new Date("2031-10-27T00:00:00.000Z"),
    });
    expect(result).toMatchObject({ status: "ok", busy: [{ start: before, end: after }] });
  });
});
