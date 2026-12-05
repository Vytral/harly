import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  enforceRateLimit: vi.fn(),
}));

vi.mock("@/server/api/auth", () => ({
  getRequestRateLimit: () => null,
}));
vi.mock("@/server/api/idempotency", () => ({
  releaseIdempotencyReservation: vi.fn(async () => undefined),
}));
vi.mock("@/server/observability/metrics", () => ({
  recordHttpError: vi.fn(),
  recordHttpRequest: vi.fn(),
}));
vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
}));
vi.mock("@/server/api/ratelimit", () => ({
  clientIp: () => "203.0.113.10",
  enforceRateLimit: mocks.enforceRateLimit,
  rateLimitResultFromError: () => null,
}));

import { GET } from "./route";
import { embedWidgetStrings } from "@/features/career-page/widget-strings";

describe("GET /embed/widget.js", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.enforceRateLimit.mockResolvedValue({
      limit: 120,
      remaining: 119,
      resetAt: Date.now() + 60_000,
    });
  });

  it("ships the legal-consent payload contract for the public application form", async () => {
    const response = await GET(
      new Request("https://harly.example/embed/widget.js?pk=pk_test"),
    );
    const script = await response.text();

    expect(response.status).toBe(200);
    expect(script).toContain("legalConfigured");
    expect(script).toContain("consentText");
    expect(script).toContain("consentGiven");
    expect(script).toContain('consentInput.type = "checkbox"');
  });

  it("ships the hidden honeypot field and sends it with the payload", async () => {
    const response = await GET(new Request("https://harly.example/embed/widget.js"));
    const script = await response.text();

    expect(script).toContain('hp.name = "_hp"');
    expect(script).toContain("payload._hp = hp.value");
    expect(() => new Function(script)).not.toThrow();
  });

  it("reads the documented data attributes and has no undefined free variables in boot", async () => {
    const response = await GET(new Request("https://harly.example/embed/widget.js"));
    const script = await response.text();

    for (const attr of ["data-pk", "data-job", "data-theme", "data-accent", "data-department", "data-limit", "data-container"]) {
      expect(script).toContain(`"${attr}"`);
    }
    // Regression: boot() once referenced an undeclared `workspace` and threw.
    expect(script).not.toMatch(/\bworkspace\b\s*&&|!workspace/);
    expect(() => new Function(script)).not.toThrow();
  });

  describe("application form", () => {
    async function widget() {
      const response = await GET(new Request("https://harly.example/embed/widget.js"));
      const script = await response.text();
      expect(() => new Function(script)).not.toThrow();
      return script;
    }

    it("renders select, consent and info questions as their own controls, not text boxes", async () => {
      const script = await widget();

      expect(script).toContain('qn.type === "select"');
      expect(script).toContain('qn.type === "consent"');
      expect(script).toContain('qn.type === "info"');
      // A consent question is answered "agree" when ticked.
      expect(script).toContain('box.checked ? "agree" : ""');
    });

    it("falls back to the hosted form for details it cannot collect", async () => {
      const script = await widget();

      expect(script).toContain("needs(pr.education) || needs(pr.experience) || needs(p.photo)");
      expect(script).toContain("fallBackToHostedForm");
    });

    it("shows the API's field errors under the field and restarts the challenge", async () => {
      const script = await widget();

      expect(script).toContain("showErrors(form, registry, err.details)");
      expect(script).toContain("resetCaptcha");
    });

    it("applies inline only when asked to, otherwise links to the hosted page", async () => {
      const script = await widget();

      expect(script).toContain('data-apply');
      expect(script).toContain("if (inlineApply)");
    });
  });

  describe("language", () => {
    it("speaks the career site's language with text from the API, every key present in the catalog", async () => {
      const response = await GET(new Request("https://harly.example/embed/widget.js"));
      const script = await response.text();
      expect(script).toContain("learnLanguage(");
      const keys = [...script.matchAll(/T\("([A-Za-z]+)"/g)].map((match) => match[1]);
      expect(keys.length).toBeGreaterThan(25);
      const english = embedWidgetStrings("en");
      for (const key of [...keys, "remote", "hybrid", "onsite"]) {
        expect(english[key], key).toBeTruthy();
      }
      expect(embedWidgetStrings("es").apply).toBe("Postularme");
    });
  });
});
