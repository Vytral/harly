import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  consume: vi.fn(),
  findActive: vi.fn(),
  enabled: vi.fn(),
  methods: vi.fn(),
  establish: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/portal-auth", () => ({
  consumeMagicLinkToken: m.consume,
  isPortalEnabled: m.enabled,
}));
vi.mock("@/lib/portal-credentials", () => ({
  auditPortalEvent: m.audit,
  findActiveCandidateByEmail: m.findActive,
}));
vi.mock("@/lib/portal-session", () => ({ establishPortalSession: m.establish }));
vi.mock("@/lib/portal-auth-methods", () => ({ getPortalAuthMethods: m.methods }));
vi.mock("@/lib/public-origin", () => ({
  getHarlyPublicOrigin: () => "https://ats.example.test",
}));

import { GET, POST } from "./route";

function post(
  token: string | null,
  headers: Record<string, string> = {},
  next?: string,
) {
  const body = new URLSearchParams(token === null ? {} : { token });
  if (next !== undefined) body.set("next", next);
  return new NextRequest("https://ats.example.test/api/portal/auth/magic", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.consume.mockResolvedValue({ workspaceId: "ws1", email: "a@example.test" });
  m.enabled.mockResolvedValue(true);
  m.methods.mockResolvedValue({ magicLink: true });
  m.findActive.mockResolvedValue({ id: "cand1" });
});

describe("portal magic link route", () => {
  it("GET never consumes the token and forwards to the confirm page", async () => {
    const res = await GET(
      new NextRequest("https://ats.example.test/api/portal/auth/magic?token=abc"),
    );
    expect(m.consume).not.toHaveBeenCalled();
    expect(m.establish).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toBe(
      "https://ats.example.test/portal/magic?token=abc",
    );
  });

  it("GET without a token goes back to login", async () => {
    const res = await GET(
      new NextRequest("https://ats.example.test/api/portal/auth/magic"),
    );
    expect(res.headers.get("location")).toContain("error=missing_token");
  });

  it("POST consumes the token, starts a session and redirects with 303", async () => {
    const res = await POST(post("abc"));
    expect(m.consume).toHaveBeenCalledWith("abc");
    expect(m.establish).toHaveBeenCalledWith("cand1", "ws1", undefined);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(
      "https://ats.example.test/portal/dashboard",
    );
  });

  it("POST never creates a candidate: a link for someone who is not (or no longer) a candidate is dead", async () => {
    m.findActive.mockResolvedValue(null);
    const res = await POST(post("abc"));
    expect(m.establish).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toContain("error=invalid_token");
  });

  it("POST with an invalid token does not start a session", async () => {
    m.consume.mockResolvedValue(null);
    const res = await POST(post("bad"));
    expect(m.establish).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toContain("error=invalid_token");
  });

  it("POST without a token is rejected", async () => {
    const res = await POST(post(null));
    expect(m.consume).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toContain("error=missing_token");
  });

  it("POST refuses cross-site submissions without consuming the token", async () => {
    const res = await POST(post("abc", { "sec-fetch-site": "cross-site" }));
    expect(m.consume).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toContain("error=invalid_token");
  });

  it("POST refuses a mismatched Origin header without consuming the token", async () => {
    const res = await POST(post("abc", { origin: "https://evil.example" }));
    expect(m.consume).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toContain("error=invalid_token");
  });

  it("POST accepts the opaque Origin a no-referrer page sends from this origin", async () => {
    // The confirm page uses referrer: no-referrer, so browsers send Origin: null.
    const res = await POST(post("abc", { origin: "null", "sec-fetch-site": "same-origin" }));
    expect(m.consume).toHaveBeenCalledWith("abc");
    expect(res.headers.get("location")).toBe("https://ats.example.test/portal/dashboard");
  });

  it("POST refuses an opaque Origin without same-origin Fetch Metadata", async () => {
    for (const site of [undefined, "same-site", "none"]) {
      m.consume.mockClear();
      const headers: Record<string, string> = { origin: "null" };
      if (site) headers["sec-fetch-site"] = site;
      const res = await POST(post("abc", headers));
      expect(m.consume).not.toHaveBeenCalled();
      expect(res.headers.get("location")).toContain("error=invalid_token");
    }
  });

  it("POST accepts the deployment's own Origin", async () => {
    const res = await POST(post("abc", { origin: "https://ats.example.test" }));
    expect(m.consume).toHaveBeenCalledWith("abc");
    expect(res.headers.get("location")).toBe("https://ats.example.test/portal/dashboard");
  });

  it("POST returns the candidate to the page they asked for", async () => {
    const res = await POST(post("abc", {}, "/portal/applications/app1"));
    expect(res.headers.get("location")).toBe(
      "https://ats.example.test/portal/applications/app1",
    );
  });

  it("a tampered destination changes where they land and nothing else", async () => {
    for (const next of ["https://evil.example", "//evil.example", "/portal/../settings", "/api/candidates"]) {
      m.establish.mockClear();
      const res = await POST(post("abc", {}, next));
      expect(m.establish).toHaveBeenCalledWith("cand1", "ws1", undefined);
      expect(res.headers.get("location")).toBe("https://ats.example.test/portal/dashboard");
    }
  });

  it("GET keeps a valid destination and drops a hostile one", async () => {
    const get = async (next: string) =>
      (await GET(new NextRequest(`https://ats.example.test/api/portal/auth/magic?token=abc&next=${encodeURIComponent(next)}`)))
        .headers.get("location");
    expect(await get("/portal/jobs")).toBe(
      "https://ats.example.test/portal/magic?token=abc&next=%2Fportal%2Fjobs",
    );
    expect(await get("//evil.example")).toBe("https://ats.example.test/portal/magic?token=abc");
  });

  it("keeps the destination when the link is dead, so a new link still leads there", async () => {
    m.consume.mockResolvedValue(null);
    const res = await POST(post("used", {}, "/portal/applications/app1"));
    expect(m.establish).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toBe(
      "https://ats.example.test/portal/login?error=invalid_token&next=%2Fportal%2Fapplications%2Fapp1",
    );
  });
});
