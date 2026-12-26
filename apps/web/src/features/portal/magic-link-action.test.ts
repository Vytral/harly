import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  magicLink: false,
  createMagicLinkToken: vi.fn(async () => "tok"),
  findActiveCandidateByEmail: vi.fn(),
  send: vi.fn(),
  createElement: vi.fn(),
  portalMagicLinkSubject: vi.fn(() => "localized-subject"),
  hasSender: true,
  pending: [] as Promise<unknown>[],
  passesRateLimit: vi.fn<(key: string, tiers: unknown) => Promise<boolean>>(async () => true),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({}),
  headers: async () => new Headers(),
}));
vi.mock("next/server", () => ({
  after: (task: () => Promise<void>) => {
    m.pending.push(new Promise((resolve) => setTimeout(resolve, 0)).then(task));
  },
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), createElement: m.createElement }));
vi.mock("drizzle-orm", () => ({
  and: vi.fn(), eq: vi.fn(), asc: vi.fn(), count: vi.fn(), desc: vi.fn(), gt: vi.fn(), inArray: vi.fn(), isNull: vi.fn(),
  sql: Object.assign(vi.fn(), { raw: vi.fn() }),
}));
vi.mock("@harly/db", () => {
  const chain: unknown = new Proxy(function () {}, {
    get: (_t, p) => (p === "then" ? (r: (v: unknown) => void) => r([{ count: 0 }]) : () => chain),
    apply: () => chain,
  });
  const tables = Object.fromEntries(
    [
      "applications", "applicationStageHistory", "activityEvents", "applicationAnswers",
      "applicationQuestions", "candidateFiles", "jobs", "offers", "signatureRecipients",
      "workspaceSettings", "consentRecords", "candidatePortalMagicLinks", "member", "organization", "user",
    ].map((k) => [k, {}]),
  );
  return { db: chain, ...tables };
});
vi.mock("@harly/emails", () => ({ PortalMagicLinkEmail: "PortalMagicLinkEmail", portalMagicLinkSubject: m.portalMagicLinkSubject }));
vi.mock("@/lib/portal-auth", () => ({
  PORTAL_SESSION_COOKIE: "c",
  createMagicLinkToken: m.createMagicLinkToken,
  deletePortalSession: vi.fn(),
  getSinglePortalWorkspace: async () => ({ id: "ws1", slug: "a" }),
  resolvePortalSession: vi.fn(),
}));
vi.mock("@/lib/portal-auth-methods", () => ({
  getPortalAuthMethods: async () => ({ magicLink: m.magicLink }),
}));
vi.mock("@/lib/email", () => ({ getWorkspaceEmailSender: async () => (m.hasSender ? { send: m.send } : null) }));
vi.mock("@/lib/portal-rate-limit", () => ({
  passesPortalRateLimit: m.passesRateLimit,
  pseudonymize: (v: string) => `h(${v})`,
}));
vi.mock("@/lib/portal-credentials", () => ({ findActiveCandidateByEmail: m.findActiveCandidateByEmail }));
vi.mock("@/server/api/ratelimit", () => ({ clientIp: () => "1.1.1.1", enforceRateLimit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({ createLogger: () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }) }));
vi.mock("@/lib/public-origin", () => ({ getHarlyPublicOrigin: () => "http://localhost:3000" }));
vi.mock("@/lib/esign/client", () => ({}));
vi.mock("@/lib/esign/offer-signing", () => ({}));
vi.mock("@/features/pipeline/stage-resolver", () => ({}));
vi.mock("@/features/jobs/config", () => ({}));
vi.mock("@/features/portal/application-validation", () => ({}));
vi.mock("@/features/applications/notifications", () => ({}));
vi.mock("@/features/applications/create-application", () => ({}));
vi.mock("@/features/jobs/visibility", () => ({}));
vi.mock("@/i18n/server", () => ({ getLocale: async () => "en", getTranslations: async () => (key: string) => key }));
vi.mock("@/features/applications/resume-upload", () => ({}));
vi.mock("@/features/applications/pipeline-order", () => ({}));
vi.mock("@/features/applications/data", () => ({}));
vi.mock("@/server/events/emit", () => ({}));
vi.mock("@/server/webhooks/emit", () => ({}));
vi.mock("@/features/offers/core", () => ({}));

import { applyToJobAction, sendPortalMagicLinkAction } from "./actions";

vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  m.pending.length = 0;
  m.hasSender = true;
  m.passesRateLimit.mockReset();
  m.passesRateLimit.mockResolvedValue(true);
  m.findActiveCandidateByEmail.mockReset();
  m.findActiveCandidateByEmail.mockResolvedValue(null);
});

describe("sendPortalMagicLinkAction server-side gating", () => {
  it("refuses and creates no token when magic link is not available", async () => {
    m.magicLink = false;
    const r = await sendPortalMagicLinkAction("a@example.com");
    await Promise.all(m.pending);
    expect(r.ok).toBe(false);
    expect(m.createMagicLinkToken).not.toHaveBeenCalled();
  });

  it("issues a token when magic link is available", async () => {
    m.magicLink = true;
    m.findActiveCandidateByEmail.mockResolvedValue({ firstName: "Casey", preferredEmailLocale: "fr" });
    const r = await sendPortalMagicLinkAction("a@example.com");
    await Promise.all(m.pending);
    expect(r.ok).toBe(true);
    expect(m.createMagicLinkToken).toHaveBeenCalledWith("ws1", "a@example.com");
    expect(m.portalMagicLinkSubject).toHaveBeenCalledWith("fr");
    expect(m.send).toHaveBeenCalledWith(expect.objectContaining({
      subject: "localized-subject",
    }));
    expect(m.createElement).toHaveBeenCalledWith("PortalMagicLinkEmail", expect.objectContaining({
      candidateName: "Casey",
      locale: "fr",
    }));
  });

  it("answers an address nobody applied with exactly like a known one, without a link or a candidate", async () => {
    m.magicLink = true;
    m.findActiveCandidateByEmail.mockResolvedValue(null);
    const r = await sendPortalMagicLinkAction("unknown@example.com");
    await Promise.all(m.pending);
    expect(r).toEqual({ ok: true });
    expect(m.createMagicLinkToken).not.toHaveBeenCalled();
    expect(m.send).not.toHaveBeenCalled();
  });

  it("answers before looking the address up, so response time does not reveal whether it applied", async () => {
    m.magicLink = true;
    m.findActiveCandidateByEmail.mockResolvedValue({ firstName: "Casey", preferredEmailLocale: null });
    const r = await sendPortalMagicLinkAction("a@example.com");
    expect(r).toEqual({ ok: true });
    // The lookup, token and email are deferred to after().
    expect(m.findActiveCandidateByEmail).not.toHaveBeenCalled();
    expect(m.createMagicLinkToken).not.toHaveBeenCalled();
    await Promise.all(m.pending);
    expect(m.createMagicLinkToken).toHaveBeenCalled();
  });

  it("uses English when the candidate has no saved email language", async () => {
    m.magicLink = true;
    m.findActiveCandidateByEmail.mockResolvedValue({ firstName: "Casey", preferredEmailLocale: null });
    const r = await sendPortalMagicLinkAction("a@example.com");
    await Promise.all(m.pending);
    expect(r).toEqual({ ok: true });
    expect(m.portalMagicLinkSubject).toHaveBeenCalledWith(null);
  });

  it("does not claim delivery in production when no sender is configured", async () => {
    m.magicLink = true;
    m.hasSender = false;
    vi.stubEnv("NODE_ENV", "production");
    m.findActiveCandidateByEmail.mockResolvedValue({ firstName: "Casey", preferredEmailLocale: null });
    const r = await sendPortalMagicLinkAction("a@example.com");
    await Promise.all(m.pending);
    expect(r.ok).toBe(false);
    expect(m.send).not.toHaveBeenCalled();
  });
});

describe("sendPortalMagicLinkAction destination", () => {
  async function emailedUrl(next?: string) {
    m.magicLink = true;
    m.createElement.mockClear();
    m.findActiveCandidateByEmail.mockResolvedValue({ firstName: "Casey", preferredEmailLocale: null });
    await sendPortalMagicLinkAction("a@example.com", next);
    await Promise.all(m.pending);
    return (m.createElement.mock.calls[0]?.[1] as { loginUrl: string }).loginUrl;
  }

  it("carries the page the candidate asked for in the emailed link", async () => {
    expect(await emailedUrl("/portal/applications/app1")).toBe(
      "http://localhost:3000/portal/magic?token=tok&next=%2Fportal%2Fapplications%2Fapp1",
    );
  });

  it("never puts a hostile destination in an email", async () => {
    expect(await emailedUrl("//evil.example")).toBe("http://localhost:3000/portal/magic?token=tok");
  });
});

describe("sendPortalMagicLinkAction per-recipient throttle", () => {
  it("uses a persistent bucket keyed by the hashed email and sends nothing once exhausted", async () => {
    m.magicLink = true;
    m.passesRateLimit.mockResolvedValue(false);
    const r = await sendPortalMagicLinkAction("Victim@Example.com");
    await Promise.all(m.pending);
    expect(r).toEqual({ ok: true });
    expect(m.passesRateLimit).toHaveBeenCalledWith(
      "magicmail:ws1:h(email:victim@example.com)",
      [{ limit: 3, windowMs: 15 * 60_000 }],
    );
    expect(m.createMagicLinkToken).not.toHaveBeenCalled();
    expect(m.send).not.toHaveBeenCalled();
  });

  it("fails closed when the rate-limit store is unavailable", async () => {
    m.magicLink = true;
    m.passesRateLimit.mockRejectedValue(new Error("db down"));
    const r = await sendPortalMagicLinkAction("a@example.com");
    await Promise.all(m.pending);
    expect(r.ok).toBe(false);
    expect(m.send).not.toHaveBeenCalled();
  });
});

describe("applyToJobAction honeypot", () => {
  it("rejects a filled honeypot before touching the session", async () => {
    const r = await applyToJobAction({ jobId: "j1", answers: {}, honeypot: "spam" });
    expect(r.ok).toBe(false);
  });
});
