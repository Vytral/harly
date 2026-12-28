import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";

const state = vi.hoisted(() => ({
  session: null as null | { user: Record<string, unknown>; session: Record<string, unknown> },
  headers: new Headers(),
}));

vi.mock("@harly/auth", () => ({ auth: { api: { getSession: async () => state.session } } }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: async () => state.session } } }));
vi.mock("@harly/auth/cookies", () => ({ getSessionCookie: () => (state.session ? "cookie" : null) }));
vi.mock("next/headers", () => ({ headers: async () => state.headers }));
vi.mock("@/server/security/reauth", () => ({ requireSensitiveReauth: async () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

import { apiKeys, customRoles, db, member, organization, session, user, workspaceSettings } from "@harly/db";

import { GET as exportAuditLog } from "@/app/api/security/audit-logs/export/route";
import { POST as consentDecision } from "@/app/oauth/consent/decision/route";
import { createApiKeyAction } from "@/features/developers/actions";
import { updateAdvancedSecurityPolicyAction } from "@/features/security/actions";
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

/** The statement operators are told to run, read from the documentation. */
function recoveryStatement() {
  const doc = readFileSync(path.resolve(__dirname, "../../../../docs/security/access-control.mdx"), "utf8");
  const statement = /```sql\n([\s\S]*?UPDATE workspace_settings[\s\S]*?)```/.exec(doc)?.[1];
  if (!statement) throw new Error("The recovery statement is missing from the documentation.");
  return statement;
}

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

  it("leaves a member it keeps out no way to create an API key", async () => {
    await arrange(KINDS[0]);
    state.headers.set("next-action", "abc123");
    const result = await createApiKeyAction({ name: "Synthetic", type: "secret", scopes: ["jobs:read"] });
    expect(result.ok).toBe(false);
    expect(await db.select().from(apiKeys).where(eq(apiKeys.workspaceId, workspaceId))).toEqual([]);
  });

  it("does not let an AI client be approved past the proxy either", async () => {
    await arrange(KINDS[0]);
    const response = await consentDecision(
      new Request("http://localhost:3000/oauth/consent/decision", {
        method: "POST",
        body: new URLSearchParams({ decision: "approve", request: "client_id=unknown", workspace: workspaceId }),
      }),
    );
    expect(response.headers.get("location") ?? "").not.toContain("code=");
  });

  describe("whatever the role", () => {
    it.each(["admin", "recruiter", "custom-hiring"])("refuses a %s the same way", async (role) => {
      await arrange(KINDS[0]);
      await db
        .insert(customRoles)
        .values({ workspaceId, key: "custom-hiring", name: "Custom hiring", permissions: ["settings:edit", "security:manage"] })
        .onConflictDoNothing();
      await db.update(member).set({ role }).where(eq(member.id, memberId));
      try {
        expect((await send("/api/notifications")).status).toBe(403);
        await expect(getWorkspaceContextOrNull()).resolves.toBeNull();
      } finally {
        await db.update(member).set({ role: "owner" }).where(eq(member.id, memberId));
      }
    });
  });

  describe.each(["suspended", "inactive"] as const)("a %s member who signed in again", (status) => {
    it("reaches no data and no workspace administration", async () => {
      await arrange();
      await db.update(member).set({ status }).where(eq(member.id, memberId));
      try {
        const response = await send("/api/auth/organization/invite-member", { method: "POST" });
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: "membership_inactive" });
        await expect(getWorkspaceContextOrNull()).resolves.toBeNull();
        expect((await send("/api/notifications")).status).toBe(403);
        expect((await send("/dashboard")).headers.get("location")).toContain("/no-workspace");
        expect(passed(await send("/no-workspace"))).toBe(true);
        expect(passed(await send("/api/auth/sign-out", { method: "POST" }))).toBe(true);
      } finally {
        await db.update(member).set({ status: "active" }).where(eq(member.id, memberId));
      }
    });
  });

  it("finds no workspace for a removed member", async () => {
    await arrange();
    await db.delete(member).where(eq(member.id, memberId));
    try {
      await expect(getWorkspaceContextOrNull()).resolves.toBeNull();
    } finally {
      await db.insert(member).values({ id: memberId, organizationId: workspaceId, userId, role: "owner", createdAt: new Date() });
    }
  });

  it("applies the policy of the workspace acted on to somebody in two", async () => {
    await db.insert(member).values({ id: `second-${memberId}`, organizationId: otherWorkspaceId, userId, role: "owner", createdAt: new Date() });
    try {
      // The strict rules belong to the first workspace; the other has none.
      await arrange(KINDS[0], otherWorkspaceId);
      expect(passed(await send("/api/notifications"))).toBe(true);
      await expect(getWorkspaceContextOrNull()).resolves.toMatchObject({ organization: { id: otherWorkspaceId } });
      // Administration can name either workspace, so both must allow it.
      expect((await send("/api/auth/organization/invite-member", { method: "POST" })).status).toBe(403);
      expect(passed(await send("/api/auth/organization/set-active", { method: "POST" }))).toBe(true);
      await arrange(KINDS[0], workspaceId);
      expect((await send("/api/notifications")).status).toBe(403);
    } finally {
      await db.delete(member).where(eq(member.id, `second-${memberId}`));
    }
  });

  it("reports combined rules one at a time, in the order a member can satisfy them", async () => {
    await arrange({
      name: "all",
      code: "",
      mustChangePassword: true,
      settings: {
        securityIpAllowlist: ["10.0.0.0/8"],
        securityAllowedDomains: ["corp.example"],
        require2fa: true,
        securityRequirePasskey: true,
      },
    });
    const code = async () => ((await (await send("/api/notifications")).json()) as { code: string }).code;
    expect(await code()).toBe("ip_not_allowed");
    state.headers.set("x-forwarded-for", "10.1.2.3");
    await db.update(session).set({ ipAddress: "10.1.2.3" }).where(eq(session.id, sessionId));
    expect(await code()).toBe("email_domain_not_allowed");
    await db.update(workspaceSettings).set({ securityAllowedDomains: [] }).where(eq(workspaceSettings.organizationId, workspaceId));
    expect(await code()).toBe("password_change_required");
    await db.update(user).set({ mustChangePassword: false }).where(eq(user.id, userId));
    expect(await code()).toBe("two_factor_required");
    await db.update(user).set({ twoFactorEnabled: true }).where(eq(user.id, userId));
    expect(await code()).toBe("passkey_required");
    expect((await send("/dashboard")).headers.get("location")).toContain("/account");
    expect(passed(await send("/account"))).toBe(true);
    expect(passed(await send("/api/passkey/register"))).toBe(true);
    await db.update(user).set({ twoFactorEnabled: false }).where(eq(user.id, userId));
  });

  it.each([
    ["10.0.0.0/8", "10.9.9.9", true],
    ["10.0.0.0/8", "::ffff:10.9.9.9", true],
    ["203.0.113.5", "203.0.113.5", true],
    ["10.0.0.0/8", "198.51.100.1", false],
    // A value the client prepends does not count: the proxy's own hop is last.
    ["10.0.0.0/8", "10.9.9.9, 198.51.100.1", false],
    // IPv6 clients and entries are not supported: they are refused.
    ["10.0.0.0/8", "2001:db8::1", false],
    ["2001:db8::/32", "2001:db8::1", false],
    ["10.0.0.0/8", "", false],
  ])("allowlist %s with client %s", async (entry, forwarded, allowed) => {
    await arrange({ name: "ip", code: "", sessionIp: forwarded, settings: { securityIpAllowlist: [entry] } });
    if (forwarded) state.headers.set("x-forwarded-for", forwarded);
    else state.headers.delete("x-forwarded-for");
    expect(passed(await send("/api/notifications"))).toBe(allowed);
  });

  describe("getting back in", () => {
    const policy = { allowedDomains: [], riskDetectionEnabled: true, reauthMinutes: 15, requirePasskey: false };

    it("refuses to save a rule that excludes whoever saves it, and lets an allowed owner fix it", async () => {
      await arrange();
      await expect(updateAdvancedSecurityPolicyAction({ ...policy, ipAllowlist: ["10.0.0.0/8"] })).resolves.toMatchObject({ ok: false });
      await arrange(KINDS[0]);
      state.headers.set("x-forwarded-for", "10.1.2.3");
      await db.update(session).set({ ipAddress: "10.1.2.3" }).where(eq(session.id, sessionId));
      await expect(updateAdvancedSecurityPolicyAction({ ...policy, ipAllowlist: [CLIENT_IP, "10.0.0.0/8"] })).resolves.toEqual({ ok: true });
    });

    it("works again at once after the documented database statement", async () => {
      await arrange({
        name: "locked out",
        code: "",
        settings: {
          securityIpAllowlist: ["10.0.0.0/8"],
          securityAllowedDomains: ["corp.example"],
          require2fa: true,
          securityRequirePasskey: true,
        },
      });
      expect((await send("/api/notifications")).status).toBe(403);
      const [own] = await db.select({ slug: organization.slug }).from(organization).where(eq(organization.id, workspaceId));
      const statement = recoveryStatement();
      expect(statement).toContain("'your-workspace'");
      await db.execute(sql.raw(statement.replace("'your-workspace'", `'${own!.slug}'`)));
      for (const path of ["/dashboard", "/settings/security", "/api/notifications"]) {
        expect(passed(await send(path)), path).toBe(true);
      }
      state.headers = new Headers(state.headers);
      await expect(getWorkspaceContextOrNull()).resolves.not.toBeNull();
    });

    it("accepts the proxy address list as the fix for a wrong client address", async () => {
      await arrange({ name: "chain", code: "", sessionIp: "10.1.2.3", settings: { securityIpAllowlist: ["10.0.0.0/8"] } });
      state.headers.set("x-forwarded-for", "10.1.2.3, 192.0.2.10");
      expect(passed(await send("/api/notifications"))).toBe(false);
      vi.stubEnv("TRUSTED_PROXY_IPS", "192.0.2.10");
      try {
        expect(passed(await send("/api/notifications"))).toBe(true);
      } finally {
        vi.unstubAllEnvs();
      }
    });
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
