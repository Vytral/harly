import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";

const state = vi.hoisted(() => ({
  session: null as null | { user: Record<string, unknown>; session: Record<string, unknown> },
  headers: new Headers(),
}));

vi.mock("@harly/auth", () => ({ auth: { api: { getSession: async () => state.session } } }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: async () => state.session } } }));
vi.mock("@harly/auth/cookies", () => ({ getSessionCookie: () => (state.session ? "cookie" : null) }));
vi.mock("next/headers", () => ({ headers: async () => state.headers }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

import { db, member, organization, session, user, workspaceSettings } from "@harly/db";

import { GET as exportAuditLog } from "@/app/api/security/audit-logs/export/route";
import { listMemberSessionsAction } from "@/features/security/session-actions";
import { getWorkspaceContext, getWorkspaceContextOrNull } from "@/features/workspaces/context";
import { proxy } from "@/proxy";

const url = process.env.AUTOMATIONS_TEST_DATABASE_URL;
if (
  url &&
  (!new URL(url).pathname.startsWith("/harly_automations_verify_") ||
    !["localhost", "127.0.0.1"].includes(new URL(url).hostname))
) {
  throw new Error("Use an isolated local automations verification database");
}

const CHROME_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 Chrome/140 Safari/537.36";
const FIREFOX_WINDOWS = "Mozilla/5.0 (Windows NT 10.0; rv:140.0) Gecko/20100101 Firefox/140.0";
const CLIENT_IP = "203.0.113.5";

type Kind = {
  name: string;
  code: string;
  settings?: Partial<typeof workspaceSettings.$inferInsert>;
  mustChangePassword?: boolean;
  sessionIp?: string;
  sessionUserAgent?: string;
};

const KINDS: Kind[] = [
  { name: "IP allowlist", code: "ip_not_allowed", settings: { securityIpAllowlist: ["10.0.0.0/8"] } },
  { name: "email domain", code: "email_domain_not_allowed", settings: { securityAllowedDomains: ["corp.example"] } },
  { name: "suspicious session", code: "session_suspicious", sessionIp: "198.51.100.7", sessionUserAgent: FIREFOX_WINDOWS },
  { name: "forced password change", code: "password_change_required", mustChangePassword: true },
  { name: "forced two-factor", code: "two_factor_required", settings: { require2fa: true } },
  { name: "required passkey", code: "passkey_required", settings: { securityRequirePasskey: true } },
];

describe.skipIf(!url)("workspace security policy on staff requests", () => {
  const workspaceId = `policy-${randomUUID()}`;
  const otherWorkspaceId = `policy-other-${randomUUID()}`;
  const userId = `policy-user-${randomUUID()}`;
  const memberId = `member-${userId}`;
  const email = `${userId}@example.test`;
  let sessionId = "";

  beforeAll(async () => {
    await db.insert(organization).values([
      { id: workspaceId, name: "Policy workspace", slug: workspaceId, createdAt: new Date() },
      { id: otherWorkspaceId, name: "Zz other workspace", slug: otherWorkspaceId, createdAt: new Date() },
    ]);
    await db.insert(user).values({ id: userId, name: "Policy member", email, createdAt: new Date(), updatedAt: new Date() });
    await db.insert(member).values({ id: memberId, organizationId: workspaceId, userId, role: "owner", createdAt: new Date() });
  });

  afterAll(async () => {
    await db.delete(user).where(eq(user.id, userId));
    await db.delete(organization).where(inArray(organization.id, [workspaceId, otherWorkspaceId]));
  });

  async function arrange(kind?: Kind, activeOrganizationId: string = workspaceId) {
    await db.delete(workspaceSettings).where(eq(workspaceSettings.organizationId, workspaceId));
    await db.insert(workspaceSettings).values({ organizationId: workspaceId, ...kind?.settings });
    await db.update(user).set({ mustChangePassword: kind?.mustChangePassword ?? false }).where(eq(user.id, userId));
    sessionId = `session-${randomUUID()}`;
    await db.insert(session).values({
      id: sessionId,
      token: sessionId,
      userId,
      activeOrganizationId,
      ipAddress: kind?.sessionIp ?? CLIENT_IP,
      userAgent: kind?.sessionUserAgent ?? CHROME_MAC,
      expiresAt: new Date(Date.now() + 3_600_000),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    state.session = { user: { id: userId, email }, session: { id: sessionId, token: sessionId, activeOrganizationId } };
  }

  beforeEach(() => {
    state.headers = new Headers({ "user-agent": CHROME_MAC, "x-forwarded-for": CLIENT_IP });
  });

  function send(path: string, init: { method?: string; headers?: Record<string, string> } = {}) {
    const headers = new Headers(state.headers);
    for (const [name, value] of Object.entries(init.headers ?? {})) headers.set(name, value);
    return proxy(new NextRequest(new URL(path, "http://localhost:3000"), { method: init.method, headers }));
  }

  const passed = (response: Response) => response.headers.get("x-middleware-next") === "1";

  const exportRequest = () =>
    new Request("http://localhost:3000/api/security/audit-logs/export?format=json", { headers: state.headers });

  it("serves a member the policy allows", async () => {
    await arrange();
    for (const path of ["/dashboard", "/api/security/audit-logs/export", "/api/realtime"]) {
      expect(passed(await send(path)), path).toBe(true);
    }
    expect((await exportAuditLog(exportRequest())).status).toBe(200);
    await expect(listMemberSessionsAction(memberId)).resolves.toBeDefined();
  });

  describe.each(KINDS)("$name", (kind) => {
    it("refuses the dashboard", async () => {
      await arrange(kind);
      expect(passed(await send("/dashboard"))).toBe(false);
    });

    it.each([
      "/api/security/audit-logs/export",
      "/api/documents/doc-1",
      "/api/offers/offer-1/letter",
      "/api/reports/advanced",
      "/api/realtime",
      "/api/storage/presign",
      "/api/auth/organization/invite-member",
      "/uploads/workspaces/w/resumes/cv.pdf",
      "/oauth/consent/decision",
    ])("answers %s with 403 and the reason", async (path) => {
      await arrange(kind);
      const response = await send(path);
      expect(response.status).toBe(403);
      expect(response.headers.get("location")).toBeNull();
      expect(await response.json()).toMatchObject({ code: kind.code });
    });

    it("does not serve the route even without the proxy", async () => {
      await arrange(kind);
      expect((await exportAuditLog(exportRequest())).status).not.toBe(200);
    });

    it("refuses a server action posted from a public page", async () => {
      await arrange(kind);
      state.headers.set("next-action", "abc123");
      expect(passed(await send("/", { method: "POST" }))).toBe(true);
      await expect(listMemberSessionsAction(memberId)).rejects.toMatchObject({ code: kind.code });
    });

    it("treats the session as signed out of the workspace", async () => {
      await arrange(kind);
      await expect(getWorkspaceContextOrNull()).resolves.toBeNull();
    });
  });

  it("keeps a killed session out after the policy deletes it", async () => {
    await arrange(KINDS[2]);
    expect((await send("/api/realtime")).status).toBe(403);
    const again = await send("/api/realtime");
    expect(again.status).toBe(401);
    expect(await again.json()).toMatchObject({ code: "session_ended" });
  });

  it("judges the workspace whose data is served when the active one has no membership", async () => {
    await arrange(KINDS[0], otherWorkspaceId);
    expect((await send("/api/realtime")).status).toBe(403);
    await expect(getWorkspaceContextOrNull()).resolves.toBeNull();
  });

  it("redirects a page to where the member can satisfy the rule", async () => {
    await arrange(KINDS[4]);
    await expect(getWorkspaceContext()).rejects.toMatchObject({ digest: expect.stringContaining("/setup-2fa") });
  });

  it("sends a member with an authenticator app to where the passkey is added", async () => {
    await arrange(KINDS[5]);
    await db.update(user).set({ twoFactorEnabled: true }).where(eq(user.id, userId));
    const response = await send("/dashboard");
    await db.update(user).set({ twoFactorEnabled: false }).where(eq(user.id, userId));
    expect(new URL(response.headers.get("location")!).pathname).toBe("/account");
  });
});
