import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { auditLogs, calendarBusyCache, db, workspaceSettings } from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { memberCalendarsChoice, readMemberCalendarsOnConnect } from "@/lib/calendar/writer";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const session = vi.hoisted(() => ({ workspaceId: "", userId: "" }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: vi.fn(async () => ({
    organization: { id: session.workspaceId },
    user: { id: session.userId },
  })),
}));

import { setReadMemberCalendarsAction } from "./member-calendar-actions";

describe.skipIf(!runPipelineIntegration)("the workspace's choice to read calendars (database)", () => {
  let fx: InterviewFixture;

  beforeAll(async () => {
    fx = await createInterviewFixture();
    session.workspaceId = fx.workspaceId;
    session.userId = fx.userId;
  });
  beforeEach(async () => {
    await db.delete(workspaceSettings).where(eq(workspaceSettings.organizationId, fx.workspaceId));
  });
  afterAll(async () => {
    await fx.cleanup();
  });

  /** What a sign-in stores, as the callbacks do. */
  const connect = () =>
    db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, gcalEnabled: true, readMemberCalendars: true })
      .onConflictDoUpdate({
        target: workspaceSettings.organizationId,
        set: { gcalEnabled: true, readMemberCalendars: readMemberCalendarsOnConnect() },
      });
  const before = (values: Partial<typeof workspaceSettings.$inferInsert>) =>
    db.insert(workspaceSettings).values({ organizationId: fx.workspaceId, ...values });
  const choice = () => memberCalendarsChoice(fx.workspaceId);

  it("starts on for a first connection, with or without a settings row", async () => {
    await connect();
    expect(await choice()).toBe(true);
    await db.delete(workspaceSettings).where(eq(workspaceSettings.organizationId, fx.workspaceId));
    await before({});
    await connect();
    expect(await choice()).toBe(true);
  });

  it.each([
    ["a new sign-in to a connected calendar", { gcalEnabled: true, gcalAccountEmail: "team@example.test" }],
    ["a second provider beside Microsoft", { outlookEnabled: true }],
    ["a revoked Microsoft login", { outlookAccountEmail: "team@example.test" }],
  ])("changes nothing on %s", async (_name, values) => {
    await before(values);
    await connect();
    expect(await choice()).toBeNull();
  });

  it("keeps a choice already made", async () => {
    await before({ readMemberCalendars: false });
    await connect();
    expect(await choice()).toBe(false);
  });

  it("deletes what was read when turned off, and records who chose", async () => {
    await db.insert(calendarBusyCache).values(
      (["google", "outlook", "ics_feed"] as const).map((provider) => ({
        workspaceId: fx.workspaceId,
        userId: fx.userId,
        provider,
        rangeStart: new Date(),
        rangeEnd: new Date(),
        fetchedAt: new Date(),
      })),
    );
    await setReadMemberCalendarsAction({ read: false, from: "gcal" });
    expect(await choice()).toBe(false);
    const left = await db.select().from(calendarBusyCache).where(eq(calendarBusyCache.workspaceId, fx.workspaceId));
    expect(left.map((row) => row.provider)).toEqual(["ics_feed"]);
    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.workspaceId, fx.workspaceId));
    expect(log).toMatchObject({ action: "integration.gcal.saved", actorId: fx.userId });
  });
});
