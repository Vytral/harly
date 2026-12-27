import { randomUUID } from "node:crypto";

import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  auditLogs,
  db,
  integrationHealth,
  member,
  notifications,
  user,
  workspaceSettings,
  mailboxes,
} from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

const session = vi.hoisted(() => ({ current: null as unknown }));
const network = vi.hoisted(() => ({ fetch: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: async () => session.current,
  getWorkspaceContextOrNull: async () => session.current,
}));
vi.mock("@/lib/ssrf", async (original) => ({
  ...(await original<typeof import("@/lib/ssrf")>()),
  safeFetchWebhook: network.fetch,
}));

import { testIntegrationAction } from "../actions";
import { getIntegrationHub } from "../hub";
import { sweepIntegrationNotices } from "./notices";
import { clearIntegrationHealth, recordIntegrationFailure, recordIntegrationSuccess } from "./repository";

const HOUR = 3_600_000;
const START = new Date("2031-03-01T00:00:00.000Z").getTime();
const at = (hours: number) => new Date(START + hours * HOUR);

describe.skipIf(!runPipelineIntegration)("integration notices (database)", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  let admin: string;
  let recruiter: string;

  async function addMember(workspaceId: string, role: string) {
    const id = `int-${randomUUID().slice(0, 8)}`;
    await db.insert(user).values({ id, name: `Synthetic ${role}`, email: `${id}@example.test`, createdAt: new Date(), updatedAt: new Date() });
    await db.insert(member).values({ id, organizationId: workspaceId, userId: id, role, createdAt: new Date() });
    return id;
  }
  const as = (userId: string, role: string, workspaceId = fx.workspaceId) => {
    session.current = {
      organization: { id: workspaceId, name: "Synthetic" },
      user: { id: userId, email: `${userId}@example.test` },
      role,
      roleKey: role,
    };
  };
  const sent = (workspaceId = fx.workspaceId) =>
    db
      .select()
      .from(notifications)
      .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.type, "integration.needs_reconnect")));
  const sentTo = async (userId: string) => (await sent()).filter((row) => row.userId === userId).length;
  const fail = (key: "gcal" | "zoom" | "slack" | "email" | "mailbox" | "jitsi", when: Date, status = 401) =>
    recordIntegrationFailure(fx.workspaceId, key, { status, message: "refused" }, { now: when });
  const work = (key: "gcal" | "zoom" | "slack", when: Date) => recordIntegrationSuccess(fx.workspaceId, key, { now: when });

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    await db.insert(member).values([
      { id: `m-${fx.userId}`, organizationId: fx.workspaceId, userId: fx.userId, role: "owner", createdAt: new Date() },
      { id: `m-${other.userId}`, organizationId: other.workspaceId, userId: other.userId, role: "owner", createdAt: new Date() },
    ]);
    admin = await addMember(fx.workspaceId, "admin");
    recruiter = await addMember(fx.workspaceId, "recruiter");
    await db.insert(workspaceSettings).values({
      organizationId: fx.workspaceId,
      jitsiEnabled: true,
      jitsiBaseUrl: "https://meet.example.test",
    });
  });
  beforeEach(async () => {
    await db.delete(integrationHealth).where(inArray(integrationHealth.workspaceId, [fx.workspaceId, other.workspaceId]));
    await db.delete(notifications).where(inArray(notifications.workspaceId, [fx.workspaceId, other.workspaceId]));
    network.fetch.mockReset();
  });
  afterAll(async () => {
    await db.delete(user).where(inArray(user.id, [admin, recruiter]));
    await fx?.cleanup();
    await other?.cleanup();
  });

  // Token revoked: zoom has no tokens stored here, so these rows stand for a
  // provider that took the access away.
  it("tells each person who can fix it once, however many failures arrive at once", async () => {
    vi.resetModules();
    // A second worker: its own copy of the modules over the same database.
    const second = await import("./repository");
    await Promise.all(
      Array.from({ length: 50 }, (_, index) =>
        (index % 2 ? second.recordIntegrationFailure : recordIntegrationFailure)(
          fx.workspaceId,
          "gcal",
          { status: 401, message: "refused" },
          { now: new Date(START + index) },
        ),
      ),
    );
    await Promise.all([sweepIntegrationNotices(at(1)), sweepIntegrationNotices(at(1))]);
    for (let hours = 2; hours < 100; hours += 25) await fail("gcal", at(hours));

    expect(await sentTo(fx.userId)).toBe(1);
    expect(await sentTo(admin)).toBe(1);
    expect(await sentTo(recruiter)).toBe(0);
    expect(await sent(other.workspaceId)).toHaveLength(0);
    const [notice] = await sent();
    expect(notice!.title).toBe("Google Calendar & Meet needs reconnecting");
    expect(notice!.href).toBe("/settings/integrations#integrations-status");
  });

  it("stays quiet while it flaps, and announces a relapse that lasts a day", async () => {
    await fail("gcal", at(0));
    for (let i = 0; i < 20; i += 1) {
      await work("gcal", at(1 + i));
      await fail("gcal", at(1.5 + i));
    }
    await sweepIntegrationNotices(at(30));
    expect(await sentTo(admin)).toBe(1);
    // Came back broken at 20.5 h and stayed so: announced after a day.
    await sweepIntegrationNotices(at(45));
    expect(await sentTo(admin)).toBe(2);
    await sweepIntegrationNotices(at(400));
    await fail("gcal", at(401));
    expect(await sentTo(admin)).toBe(2);
  });

  it("announces at once a breakage after a full day of working", async () => {
    await fail("gcal", at(0));
    await work("gcal", at(1));
    await work("gcal", at(20));
    await fail("gcal", at(26));
    expect(await sentTo(admin)).toBe(2);
  });

  it("does not take an expired failure streak for a recovery", async () => {
    for (const minutes of [0, 1, 2]) await fail("jitsi", at(minutes / 60), 503);
    for (const hours of [30, 30.01, 30.02]) await fail("jitsi", at(hours), 503);
    expect(await sentTo(admin)).toBe(1);
  });

  it("sends one notice for integrations signed in to the same account", async () => {
    await db
      .update(workspaceSettings)
      .set({ emailEnabled: true, emailProvider: "smtp", emailFrom: "team@example.test", emailSmtpUser: "team@example.test" })
      .where(eq(workspaceSettings.organizationId, fx.workspaceId));
    await db.insert(mailboxes).values({
      workspaceId: fx.workspaceId,
      address: "Team@example.test",
      enabled: true,
      imapHost: "imap.example.test",
      imapPort: 993,
      imapTls: true,
      imapUser: "team@example.test",
      sourceFolder: "INBOX",
      smtpHost: "smtp.example.test",
      smtpPort: 465,
      smtpTls: true,
      smtpUser: "team@example.test",
      imapPasswordCiphertext: "x",
      imapPasswordIv: "x",
      imapPasswordTag: "x",
      smtpPasswordCiphertext: "x",
      smtpPasswordIv: "x",
      smtpPasswordTag: "x",
    });
    await fail("email", at(0));
    await fail("mailbox", at(1));
    expect(await sentTo(admin)).toBe(1);
  });

  it("keeps one notice when the settings are saved while it is still broken", async () => {
    await recordIntegrationFailure(fx.workspaceId, "ai", { status: 401 }, { now: at(0) });
    await clearIntegrationHealth(fx.workspaceId, "ai", { keepNotice: true });
    await recordIntegrationFailure(fx.workspaceId, "ai", { status: 401 }, { now: at(1) });
    expect(await sentTo(admin)).toBe(1);
    const [notice] = (await sent()).filter((row) => row.userId === admin);
    expect(notice!.href).toBe("/settings/ai/configure");
  });

  it("starts over after a disconnect", async () => {
    await fail("gcal", at(0));
    await clearIntegrationHealth(fx.workspaceId, "gcal");
    await fail("gcal", at(1));
    // The second breakage is a new connection's, with the same dedupe rules.
    expect(await sentTo(admin)).toBe(2);
  });

  it("stores and shows nothing a provider said, and no secret", async () => {
    const canary = "CANARY-sk_live_hunter2 jane.candidate@example.test";
    network.fetch.mockRejectedValue(new Error(`connect failed ${canary}`));
    as(admin, "admin");
    for (let i = 0; i < 3; i += 1) expect(await testIntegrationAction("jitsi")).toBe("refused");
    const hub = await getIntegrationHub();
    const stored = [
      await db.select().from(integrationHealth).where(eq(integrationHealth.workspaceId, fx.workspaceId)),
      await sent(),
      await db.select().from(auditLogs).where(eq(auditLogs.workspaceId, fx.workspaceId)),
    ];
    const jitsi = hub.find((entry) => entry.key === "jitsi")!;
    expect(jitsi).toMatchObject({ state: "error", problem: "refused", account: "meet.example.test" });
    expect(jitsi.activity.map((item) => item.activity)).toContain("tested");
    expect(await sentTo(admin)).toBe(1);
    expect(JSON.stringify([hub, stored])).not.toMatch(/CANARY|hunter2|jane\.candidate/);
  });

  it("limits how often one integration can be tested", async () => {
    network.fetch.mockResolvedValue(new Response("", { status: 200 }));
    as(admin, "admin");
    const outcomes = [];
    for (let i = 0; i < 7; i += 1) outcomes.push(await testIntegrationAction("jitsi"));
    // Three tries were used by the previous test.
    expect(outcomes.filter((outcome) => outcome === "rate_limited").length).toBeGreaterThanOrEqual(2);
    expect(network.fetch.mock.calls.length).toBeLessThanOrEqual(5);
  });

  it("refuses people who cannot manage integrations, and reads only their workspace", async () => {
    await fail("gcal", at(0));
    as(recruiter, "recruiter");
    await expect(getIntegrationHub()).rejects.toMatchObject({ code: "forbidden" });
    await expect(testIntegrationAction("jitsi")).rejects.toThrow();
    await expect(testIntegrationAction("ai")).rejects.toThrow();
    as(other.userId, "owner", other.workspaceId);
    const theirs = await getIntegrationHub();
    expect(theirs.find((entry) => entry.key === "gcal")).toMatchObject({ state: "not_connected", activity: [] });
    expect(await testIntegrationAction("jitsi")).toBe("not_connected");
    expect(network.fetch).not.toHaveBeenCalled();
  });
});
