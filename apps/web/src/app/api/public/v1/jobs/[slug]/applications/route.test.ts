import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  enforceRateLimit: vi.fn(),
  resolvePublicWorkspace: vi.fn(),
  getPublicJobApplicationContext: vi.fn(),
  createPublicApplication: vi.fn(),
  createApplicationFormSchema: vi.fn(),
  validateApplicationQuestionAnswers: vi.fn(),
  verifyCaptchaToken: vi.fn(),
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
vi.mock("@/features/applications/data", () => ({
  getPublicJobApplicationContext: mocks.getPublicJobApplicationContext,
  createPublicApplication: mocks.createPublicApplication,
}));
vi.mock("@/lib/validations/applications", () => ({
  createApplicationFormSchema: mocks.createApplicationFormSchema,
  validateApplicationQuestionAnswers: mocks.validateApplicationQuestionAnswers,
}));
vi.mock("@/server/api/public", () => ({
  resolvePublicWorkspace: mocks.resolvePublicWorkspace,
}));
vi.mock("@/server/api/ratelimit", () => ({
  clientIp: () => "203.0.113.10",
  enforceRateLimit: mocks.enforceRateLimit,
  rateLimitResultFromError: () => null,
}));
vi.mock("@/lib/captcha", () => ({
  verifyCaptchaToken: mocks.verifyCaptchaToken,
}));
// The career site language is read from the database; these tests have none.
vi.mock("@/features/career-page/site-locale", () => ({
  getCareerSiteLocale: vi.fn(async () => "en"),
}));

import { ApiError } from "@harly/api";
import { POST } from "./route";

const APPLICATION_VALUES = {
  firstName: "Ada",
  lastName: "Lovelace",
  email: "ada@example.com",
  questionAnswers: {},
};

const CONTEXT = {
  workspaceId: "ws-1",
  applicationConfig: {
    questions: [],
    legalConfigured: true,
    consentText: "I agree to Acme's privacy policy.",
  },
};

function request(body: Record<string, unknown>) {
  return new Request("https://harly.example/api/public/v1/jobs/engineer/applications", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": "candidate-browser/1.0",
      "x-real-ip": "203.0.113.10",
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/public/v1/jobs/[slug]/applications", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.enforceRateLimit.mockResolvedValue({
      limit: 10,
      remaining: 9,
      resetAt: Date.now() + 60_000,
    });
    mocks.resolvePublicWorkspace.mockResolvedValue({
      workspaceId: "ws-1",
      slug: "acme",
    });
    mocks.getPublicJobApplicationContext.mockResolvedValue(CONTEXT);
    mocks.createApplicationFormSchema.mockReturnValue({
      safeParse: () => ({ success: true, data: APPLICATION_VALUES }),
    });
    mocks.validateApplicationQuestionAnswers.mockReturnValue({});
    mocks.verifyCaptchaToken.mockResolvedValue(true);
    mocks.createPublicApplication.mockResolvedValue({
      ok: true,
      applicationId: "application-1",
      candidateId: "candidate-1",
    });
  });

  it("returns the transport-level 429 and stops before resolving the workspace", async () => {
    mocks.enforceRateLimit.mockRejectedValue(ApiError.rateLimited());

    const response = await POST(request({}), {
      params: Promise.resolve({ slug: "engineer" }),
    });

    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({
      error: { code: "rate_limited" },
    });
    expect(mocks.resolvePublicWorkspace).not.toHaveBeenCalled();
  });

  it("throttles a single recipient address after the challenge and creates nothing", async () => {
    mocks.enforceRateLimit.mockImplementation(async (key: string) => {
      if (key.startsWith("public:apply:email:")) throw ApiError.rateLimited();
      return { limit: 10, remaining: 9, resetAt: Date.now() + 60_000 };
    });

    const response = await POST(request({ ...APPLICATION_VALUES, consentGiven: true }), {
      params: Promise.resolve({ slug: "engineer" }),
    });

    expect(response.status).toBe(429);
    expect(mocks.verifyCaptchaToken).toHaveBeenCalled();
    expect(mocks.createPublicApplication).not.toHaveBeenCalled();
  });

  it("rejects submissions that fill the hidden honeypot field", async () => {
    const response = await POST(
      request({ ...APPLICATION_VALUES, consentGiven: true, _hp: "http://spam.example" }),
      { params: Promise.resolve({ slug: "engineer" }) },
    );

    expect(response.status).toBe(400);
    expect(mocks.createPublicApplication).not.toHaveBeenCalled();
  });

  it("accepts an empty honeypot field", async () => {
    const response = await POST(
      request({ ...APPLICATION_VALUES, consentGiven: true, _hp: "" }),
      { params: Promise.resolve({ slug: "engineer" }) },
    );

    expect(response.status).toBeLessThan(300);
    expect(mocks.createPublicApplication).toHaveBeenCalled();
  });

  it("requires configured legal consent before creating an application", async () => {
    const response = await POST(
      request({ ...APPLICATION_VALUES, consentGiven: false }),
      { params: Promise.resolve({ slug: "engineer" }) },
    );

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      error: { message: expect.stringMatching(/privacy policy/i) },
    });
    expect(mocks.createPublicApplication).not.toHaveBeenCalled();
  });

  it("passes the consent evidence and the candidate's language to the domain service", async () => {
    const response = await POST(
      new Request("https://harly.example/api/public/v1/jobs/engineer/applications", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "candidate-browser/1.0",
          "x-real-ip": "203.0.113.10",
          "accept-language": "pt-BR,pt;q=0.9,en;q=0.5",
        },
        body: JSON.stringify({ ...APPLICATION_VALUES, consentGiven: true }),
      }),
      { params: Promise.resolve({ slug: "engineer" }) },
    );

    expect(response.status).toBe(201);
    expect(mocks.createPublicApplication).toHaveBeenCalledWith(
      { jobSlug: "engineer", workspaceSlug: "acme" },
      APPLICATION_VALUES,
      {
        channel: "public_api",
        consent: {
          given: true,
          ipAddress: "203.0.113.10",
          userAgent: "candidate-browser/1.0",
        },
        locale: "pt-BR",
      },
    );
  });

  it("does not guess a language when the browser sent none", async () => {
    await POST(request({ ...APPLICATION_VALUES, consentGiven: true }), {
      params: Promise.resolve({ slug: "engineer" }),
    });

    expect(mocks.createPublicApplication.mock.calls[0]?.[2]).toMatchObject({ locale: null });
  });

  it("checks the challenge only after the submission is valid", async () => {
    mocks.createApplicationFormSchema.mockReturnValue({
      safeParse: () => ({
        success: false,
        error: { flatten: () => ({ fieldErrors: { email: ["Enter a valid email."] } }) },
      }),
    });

    const response = await POST(request({ ...APPLICATION_VALUES, consentGiven: true }), {
      params: Promise.resolve({ slug: "engineer" }),
    });

    expect(response.status).toBe(422);
    // A CAPTCHA token works once: a refused form must not spend it.
    expect(mocks.verifyCaptchaToken).not.toHaveBeenCalled();
  });

  it("answers a duplicate exactly like a first application, so it never reveals who applied", async () => {
    mocks.createPublicApplication.mockResolvedValue({
      ok: false,
      code: "alreadyApplied",
      message: "You've already applied to this job.",
    });

    const response = await POST(request({ ...APPLICATION_VALUES, consentGiven: true }), {
      params: Promise.resolve({ slug: "engineer" }),
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ data: { received: true } });
  });

  it.each([
    ["jobUnavailable", 404],
    ["resumeInvalid", 422],
    ["resumeRequired", 422],
    ["consentRequired", 422],
    ["notAccepting", 409],
    ["candidateBeingCreated", 409],
  ])("maps %s to HTTP %i", async (code, status) => {
    mocks.createPublicApplication.mockResolvedValue({ ok: false, code, message: code });

    const response = await POST(request({ ...APPLICATION_VALUES, consentGiven: true }), {
      params: Promise.resolve({ slug: "engineer" }),
    });

    expect(response.status).toBe(status);
  });
});
