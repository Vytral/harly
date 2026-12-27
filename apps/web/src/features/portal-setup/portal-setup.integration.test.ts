import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import path from "node:path";

/*
 * "Is the portal free?" is a question about the whole installation, and other
 * suites turn portals on in the shared database, so this one has its own.
 */
const setup = await vi.hoisted(async () => {
  const run = process.env.RUN_PIPELINE_STAGE_INTEGRATION === "1";
  const context = { current: null as unknown, demo: false };
  if (!run) return { run, context, shared: "", name: "" };
  const shared = process.env.DATABASE_URL!;
  const url = new URL(shared);
  const name = `${url.pathname.slice(1)}_portalsetup`;
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.toString();
  return { run, context, shared, name };
});

vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: async () => undefined }));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: async () => {
    if (!setup.context.current) throw new Error("Forbidden");
    return setup.context.current;
  },
}));
vi.mock("@harly/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@harly/config")>()),
  isDemoMode: () => setup.context.demo,
}));

import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";

import { NEW_WORKSPACE_SETTINGS } from "@harly/auth/new-workspace-defaults";
import { createDatabaseClient, db, member, organization, user, workspaceSettings } from "@harly/db";

import { savePortalSettingsAction } from "@/features/workspaces/portal-settings-actions";

import { createdWorkspace } from "./creator";
import { answerPortalQuestionAction, getPortalOverviewAction } from "./actions";
import { declinePortal, setPortalEnabled } from "./enablement";
import { portalInvitationDue } from "./invitation";
import { getPortalOverview } from "./overview";

let next = 0;
/** `fresh` as setup creates it, `old` as 0.6.4 left it: no row, or all unset. */
async function workspace(kind: "fresh" | "old" | "no-row" = "old") {
  const id = `portal-setup-${++next}`;
  await db.insert(organization).values({ id, name: id, slug: id, createdAt: new Date() });
  if (kind !== "no-row") {
    await db.insert(workspaceSettings).values({ organizationId: id, ...(kind === "fresh" ? NEW_WORKSPACE_SETTINGS : {}) });
  }
  return id;
}
async function settings(id: string) {
  const [row] = await db.select().from(workspaceSettings).where(eq(workspaceSettings.organizationId, id));
  return row;
}
const as = (id: string, role = "owner") => {
  setup.context.current = { organization: { id }, role, user: { id: "u", email: "owner@example.test" } };
};

describe.skipIf(!setup.run)("candidate portal setup (database)", () => {
  async function admin(statement: string) {
    const client = createDatabaseClient(setup.shared);
    try {
      await client.db.execute(sql.raw(statement));
    } finally {
      await client.sql.end({ timeout: 1 });
    }
  }
  beforeAll(async () => {
    await admin(`DROP DATABASE IF EXISTS "${setup.name}" WITH (FORCE)`);
    await admin(`CREATE DATABASE "${setup.name}"`);
    const client = createDatabaseClient(process.env.DATABASE_URL!);
    try {
      await migrate(client.db, { migrationsFolder: path.resolve(process.cwd(), "../../packages/db/migrations") });
    } finally {
      await client.sql.end({ timeout: 1 });
    }
  }, 120_000);
  afterAll(async () => {
    await admin(`DROP DATABASE IF EXISTS "${setup.name}" WITH (FORCE)`);
  });
  beforeEach(async () => {
    setup.context.current = null;
    setup.context.demo = false;
    await db.delete(organization);
  });

  it("describes a new workspace with messages and withdrawal, and an old one without", async () => {
    const fresh = await workspace("fresh");
    expect(await getPortalOverview(fresh)).toMatchObject({
      enabled: false,
      answered: false,
      takenByAnother: false,
      methods: ["password", "accessCode"],
      messages: true,
      withdraw: true,
      showStatus: true,
    });
    for (const id of [await workspace("old"), await workspace("no-row")]) {
      expect(await getPortalOverview(id)).toMatchObject({ enabled: false, answered: false, messages: false, withdraw: false });
    }
  });

  it.each(["fresh", "old"] as const)("yes on a %s workspace turns on the portal and nothing else", async (kind) => {
    const id = await workspace(kind);
    const before = await settings(id);
    as(id);
    expect(await answerPortalQuestionAction("yes")).toEqual({ ok: true });
    const after = await settings(id);
    expect(after).toEqual({
      ...before,
      candidatePortalEnabled: true,
      candidatePortalPromptAnsweredAt: expect.any(Date),
      updatedAt: expect.any(Date),
    });
  });

  it("no records the answer, stops the invitation and never writes the switch", async () => {
    const id = await workspace("no-row");
    expect(await portalInvitationDue(id)).toBe(true);
    as(id);
    expect(await answerPortalQuestionAction("no")).toEqual({ ok: true });
    expect(await settings(id)).toMatchObject({ candidatePortalEnabled: false, candidateMessagesEnabled: null, candidateWithdrawEnabled: null });
    expect(await portalInvitationDue(id)).toBe(false);
    // A second tab repeating it keeps the first answer's time.
    const answeredAt = (await settings(id)).candidatePortalPromptAnsweredAt;
    expect(await declinePortal(id)).toEqual({ ok: true });
    expect((await settings(id)).candidatePortalPromptAnsweredAt).toEqual(answeredAt);
  });

  it("a stale no does not turn off, or claim to, a portal turned on elsewhere", async () => {
    const id = await workspace("fresh");
    as(id);
    await savePortalSettingsAction(true);
    expect(await answerPortalQuestionAction("no")).toEqual({ ok: false, stale: true, error: "alreadyOn" });
    expect((await settings(id)).candidatePortalEnabled).toBe(true);
  });

  it("a later yes wins over an earlier no", async () => {
    const id = await workspace("fresh");
    as(id);
    await answerPortalQuestionAction("no");
    expect(await answerPortalQuestionAction("yes")).toEqual({ ok: true });
    expect((await settings(id)).candidatePortalEnabled).toBe(true);
  });

  it("turning it off in Settings is an answer, so nobody is invited again", async () => {
    const id = await workspace("old");
    as(id);
    await savePortalSettingsAction(false);
    expect(await portalInvitationDue(id)).toBe(false);
    expect(await getPortalOverview(id)).toMatchObject({ enabled: false, answered: true });
  });

  it("refuses a second portal from the question and from Settings, and says so", async () => {
    const first = await workspace("fresh");
    const second = await workspace("fresh");
    await setPortalEnabled(first, true);
    expect(await getPortalOverview(second)).toMatchObject({ takenByAnother: true });
    expect(await portalInvitationDue(second)).toBe(false);
    as(second);
    expect(await answerPortalQuestionAction("yes")).toEqual({ ok: false, stale: true, error: "taken" });
    expect(await savePortalSettingsAction(true)).toEqual({ ok: false, error: "taken" });
    expect(await settings(second)).toMatchObject({ candidatePortalEnabled: false, candidatePortalPromptAnsweredAt: null });
    // Free again once the first gives it up.
    await setPortalEnabled(first, false);
    expect(await answerPortalQuestionAction("yes")).toEqual({ ok: true });
  });

  it("lets only one of two simultaneous answers have the portal", async () => {
    const ids = [await workspace("fresh"), await workspace("no-row"), await workspace("old")];
    const results = await Promise.all(ids.map((id) => setPortalEnabled(id, true)));
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    const rows = await db.select().from(workspaceSettings).where(eq(workspaceSettings.candidatePortalEnabled, true));
    expect(rows).toHaveLength(1);
  });

  it("leaves installations that already have two portals as they are", async () => {
    const first = await workspace("fresh");
    const second = await workspace("old");
    await setPortalEnabled(first, true);
    await db.update(workspaceSettings).set({ candidatePortalEnabled: true }).where(eq(workspaceSettings.organizationId, second));
    expect(await setPortalEnabled(second, true)).toEqual({ ok: true });
    expect(await setPortalEnabled(second, false)).toEqual({ ok: true });
    expect((await settings(first)).candidatePortalEnabled).toBe(true);
  });

  it("asks only whoever created the workspace, not an owner invited later", async () => {
    const id = await workspace("old");
    for (const [userId, createdAt] of [["creator", "2026-01-01"], ["invited", "2026-02-01"]]) {
      await db.insert(user).values({ id: userId!, name: userId!, email: `${userId}@example.test` });
      await db.insert(member).values({ id: `m-${userId}`, organizationId: id, userId: userId!, role: "owner", createdAt: new Date(createdAt!) });
    }
    expect(await createdWorkspace(id, "creator")).toBe(true);
    expect(await createdWorkspace(id, "invited")).toBe(false);
  });

  it("is answered only by an owner or administrator, outside the demo", async () => {
    const id = await workspace("old");
    for (const refused of ["recruiter", "custom-role", null]) {
      if (refused) as(id, refused);
      else setup.context.current = null;
      expect(await answerPortalQuestionAction("yes")).toEqual({ ok: false, error: "saveFailed" });
      expect(await getPortalOverviewAction()).toBeNull();
    }
    setup.context.demo = true;
    as(id);
    expect(await answerPortalQuestionAction("yes")).toEqual({ ok: false, error: "saveFailed" });
    expect(await settings(id)).toMatchObject({ candidatePortalEnabled: false, candidatePortalPromptAnsweredAt: null });
    setup.context.demo = false;
    as(id, "admin");
    expect(await answerPortalQuestionAction("yes")).toEqual({ ok: true });
  });
});
