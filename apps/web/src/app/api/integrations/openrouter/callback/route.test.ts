import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  requirePermission: vi.fn(),
  verifyNonce: vi.fn(),
  save: vi.fn(),
  status: vi.fn(),
  audit: vi.fn(),
  openCookie: vi.fn(),
  exchange: vi.fn(),
  demo: vi.fn(),
}));

vi.mock("@harly/config", () => ({ isDemoMode: m.demo }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: m.getSession } } }));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: m.requirePermission,
}));
vi.mock("@/server/oauth-state", () => ({ verifyAndConsumeOauthStateNonce: m.verifyNonce }));
vi.mock("@/features/workspaces/ai-settings-actions", () => ({ saveAiSettingsAction: m.save }));
vi.mock("@/lib/ai/config", () => ({ getWorkspaceAiStatus: m.status }));
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: m.audit }));
vi.mock("@/lib/public-origin", () => ({
  getHarlyPublicOrigin: () => "https://ats.example.test",
}));
vi.mock("@/lib/ai/openrouter-oauth", async (orig) => ({
  ...(await orig<typeof import("@/lib/ai/openrouter-oauth")>()),
  openPkceCookie: m.openCookie,
  exchangeOpenRouterCode: m.exchange,
}));

import { GET } from "./route";

const BASE = "https://ats.example.test/api/integrations/openrouter/callback";

function req(query: string, cookie = "sealed") {
  return new NextRequest(`${BASE}${query}`, {
    headers: cookie ? { cookie: `harly_openrouter_pkce=${cookie}` } : {},
  });
}

function location(res: Response) {
  return new URL(res.headers.get("location")!);
}

beforeEach(() => {
  vi.resetAllMocks();
  m.demo.mockReturnValue(false);
  m.getSession.mockResolvedValue({
    user: { id: "user-1", email: "admin@example.test" },
    session: { activeOrganizationId: "ws-1" },
  });
  m.requirePermission.mockResolvedValue({});
  m.openCookie.mockReturnValue({ v: "verifier", s: "state-1", u: "user-1", w: "ws-1", e: 0 });
  m.verifyNonce.mockResolvedValue({ ok: true, workspaceId: "ws-1" });
  m.exchange.mockResolvedValue({ ok: true, key: "sk-or-test-secret" });
  m.status.mockResolvedValue({
    enabled: false,
    provider: null,
    modelId: null,
    baseUrl: null,
    hasApiKey: false,
    autoScore: false,
  });
  m.save.mockResolvedValue({ ok: true });
});

describe("GET /api/integrations/openrouter/callback", () => {
  it("exchanges the code and saves the key through the AI settings action", async () => {
    const res = await GET(req("?code=c1&state=state-1"));
    expect(location(res).searchParams.get("openrouter")).toBe("connected");
    expect(location(res).pathname).toBe("/settings/ai");
    expect(m.exchange).toHaveBeenCalledWith({ code: "c1", verifier: "verifier" });
    expect(m.verifyNonce).toHaveBeenCalledWith({
      state: "state-1",
      userId: "user-1",
      workspaceId: "ws-1",
      provider: "openrouter",
    });
    expect(m.save).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "openrouter",
        apiKey: "sk-or-test-secret",
        enabled: true,
        modelId: expect.any(String),
      }),
    );
    expect(m.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "integration.openrouter.connected" }),
    );
    expect(JSON.stringify(m.audit.mock.calls)).not.toContain("sk-or-test-secret");
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("keeps the existing model and toggles when OpenRouter is already configured", async () => {
    m.status.mockResolvedValue({
      enabled: false,
      provider: "openrouter",
      modelId: "anthropic/claude-test",
      baseUrl: null,
      hasApiKey: true,
      autoScore: true,
    });
    await GET(req("?code=c1&state=state-1"));
    expect(m.save).toHaveBeenCalledWith(
      expect.objectContaining({
        modelId: "anthropic/claude-test",
        enabled: false,
        autoScore: true,
      }),
    );
  });

  it("rejects a signed-out user", async () => {
    m.getSession.mockResolvedValue(null);
    const res = await GET(req("?code=c1&state=state-1"));
    expect(location(res).searchParams.get("openrouter_error")).toBe("unauthorized");
    expect(m.exchange).not.toHaveBeenCalled();
  });

  it("reports a denied authorization without exchanging", async () => {
    const res = await GET(req("?error=access_denied"));
    expect(location(res).searchParams.get("openrouter_error")).toBe("denied");
    expect(m.exchange).not.toHaveBeenCalled();
  });

  it("rejects users who lost the permission before spending the nonce", async () => {
    m.requirePermission.mockRejectedValue(new Error("no"));
    const res = await GET(req("?code=c1&state=state-1"));
    expect(location(res).searchParams.get("openrouter_error")).toBe("forbidden");
    expect(m.verifyNonce).not.toHaveBeenCalled();
  });

  it.each([
    ["missing cookie", () => m.openCookie.mockReturnValue(null)],
    ["state mismatch", () => m.openCookie.mockReturnValue({ v: "v", s: "other", u: "user-1", w: "ws-1", e: 0 })],
    ["other user", () => m.openCookie.mockReturnValue({ v: "v", s: "state-1", u: "user-2", w: "ws-1", e: 0 })],
    ["other workspace", () => m.openCookie.mockReturnValue({ v: "v", s: "state-1", u: "user-1", w: "ws-2", e: 0 })],
    ["spent or unknown nonce", () => m.verifyNonce.mockResolvedValue({ ok: false, error: "x" })],
  ])("rejects invalid state: %s", async (_n, arrange) => {
    arrange();
    const res = await GET(req("?code=c1&state=state-1"));
    expect(location(res).searchParams.get("openrouter_error")).toBe("invalid_state");
    expect(m.exchange).not.toHaveBeenCalled();
    expect(m.save).not.toHaveBeenCalled();
  });

  it("reports exchange failures without detail and saves nothing", async () => {
    m.exchange.mockResolvedValue({ ok: false });
    const res = await GET(req("?code=c1&state=state-1"));
    expect(location(res).searchParams.get("openrouter_error")).toBe("exchange_failed");
    expect(res.headers.get("location")).not.toContain("sk-or");
    expect(m.save).not.toHaveBeenCalled();
  });

  it("reports save failures and skips the audit entry", async () => {
    m.save.mockResolvedValue({ ok: false, error: "boom" });
    const res = await GET(req("?code=c1&state=state-1"));
    expect(location(res).searchParams.get("openrouter_error")).toBe("save_failed");
    expect(m.audit).not.toHaveBeenCalled();
  });
});
