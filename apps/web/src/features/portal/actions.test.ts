import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  dbSelect: vi.fn(),
  resolvePortalSession: vi.fn(),
  validatePortalApplication: vi.fn(),
  createApplication: vi.fn(),
  getApplicationConflictMessage: vi.fn(),
  headers: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: mocks.cookies,
  headers: mocks.headers,
}));
vi.mock("drizzle-orm", () => ({
  and: vi.fn(),
  asc: vi.fn(),
  count: vi.fn(),
  eq: vi.fn(),
  gt: vi.fn(),
  inArray: vi.fn(),
  isNull: vi.fn(),
  sql: vi.fn(),
}));
vi.mock("@harly/db", () => ({
  db: { select: mocks.dbSelect },
  applications: {},
  jobs: {},
  offers: {},
  signatureRecipients: {},
  workspaceSettings: {},
  candidatePortalMagicLinks: {},
  member: {},
  organization: {},
  user: {},
}));
vi.mock("@/lib/portal-auth", () => ({
  PORTAL_SESSION_COOKIE: "portal-session",
  resolvePortalSession: mocks.resolvePortalSession,
}));
vi.mock("@/lib/portal-credentials", () => ({ findActiveCandidateByEmail: vi.fn() }));
vi.mock("@/features/jobs/config", () => ({
  normalizeJobApplicationConfig: () => ({
    sections: { profile: { resume: { visibility: "optional" } } },
    questions: [
      { id: "why", label: "Why us?", type: "text", required: true },
    ],
  }),
}));
vi.mock("@/features/jobs/visibility", () => ({ publicJobVisibilityConditions: () => "visible" }));
vi.mock("@/features/portal/application-validation", () => ({
  validatePortalApplication: mocks.validatePortalApplication,
}));
vi.mock("@/features/applications/create-application", () => ({
  createApplication: mocks.createApplication,
}));
vi.mock("@/features/applications/data", () => ({
  getApplicationConflictMessage: mocks.getApplicationConflictMessage,
}));
vi.mock("@/server/api/ratelimit", () => ({ clientIp: () => "1.1.1.1", enforceRateLimit: vi.fn() }));
vi.mock("@/lib/logger", () => ({ createLogger: () => ({ error: vi.fn() }) }));
vi.mock("@harly/emails", () => ({}));
vi.mock("@/lib/email", () => ({ getWorkspaceEmailSender: vi.fn() }));
vi.mock("@/i18n/server", () => ({
  getLocale: async () => "es",
  getTranslations: async () => (key: string) => key,
}));

import { applyToJobAction } from "./actions";

function query(value: unknown) {
  const builder: unknown = new Proxy(function () {}, {
    get(_target, property) {
      if (property === "then") return (resolve: (result: unknown) => void) => resolve(value);
      return () => builder;
    },
    apply() {
      return builder;
    },
  });
  return builder;
}

describe("applyToJobAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dbSelect.mockReset();
    mocks.cookies.mockResolvedValue({ get: () => ({ value: "session-token" }) });
    mocks.headers.mockResolvedValue(new Headers({ "user-agent": "test-agent" }));
    mocks.resolvePortalSession.mockResolvedValue({
      workspaceId: "workspace_1",
      candidateId: "candidate_1",
      email: "ada@example.com",
    });
    mocks.validatePortalApplication.mockReturnValue({ ok: true, answers: { why: "Because" } });
    mocks.getApplicationConflictMessage.mockReturnValue(null);
    mocks.dbSelect.mockReturnValue(query([{ id: "job-1", applicationConfig: {} }]));
    mocks.createApplication.mockResolvedValue({
      ok: true,
      application: { id: "application-1" },
    });
  });

  it("goes through the shared application service as the portal channel", async () => {
    const result = await applyToJobAction({
      jobId: "job-1",
      answers: { why: "Because" },
      consentGiven: true,
    });

    expect(result).toEqual({ ok: true, applicationId: "application-1" });
    expect(mocks.createApplication).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace_1",
        jobId: "job-1",
        channel: "portal",
        candidate: { kind: "existing", candidateId: "candidate_1" },
        locale: "es",
        submission: expect.objectContaining({
          questionAnswers: { why: "Because" },
          consent: { given: true, ipAddress: "1.1.1.1", userAgent: "test-agent" },
        }),
      }),
    );
  });

  it("validates against the job's current form, not stored question rows", async () => {
    await applyToJobAction({ jobId: "job-1", answers: {} });

    expect(mocks.validatePortalApplication).toHaveBeenCalledWith(
      expect.objectContaining({
        questions: [expect.objectContaining({ key: "why", required: true })],
      }),
    );
  });

  it("refuses a job that is draft, closed or expired", async () => {
    mocks.dbSelect.mockReturnValue(query([]));

    const result = await applyToJobAction({ jobId: "job-1", answers: {} });

    expect(result).toEqual({ ok: false, error: "jobNotOpen" });
    expect(mocks.createApplication).not.toHaveBeenCalled();
  });

  it.each([
    ["alreadyApplied", "alreadyApplied"],
    ["jobNotOpen", "jobNotOpen"],
    ["notAccepting", "pipelineNotConfigured"],
    ["resumeInvalid", "resumeInvalid"],
    ["consentRequired", "consentRequired"],
  ])("explains a refused application (%s)", async (code, message) => {
    mocks.createApplication.mockResolvedValue({ ok: false, code });

    const result = await applyToJobAction({ jobId: "job-1", answers: {} });

    expect(result).toEqual({ ok: false, error: message });
  });

  it("turns a duplicate race into the known conflict result", async () => {
    const duplicate = Object.assign(new Error("duplicate"), {
      code: "23505",
      constraint: "applications_workspace_candidate_job_idx",
    });
    mocks.createApplication.mockRejectedValue(duplicate);
    mocks.getApplicationConflictMessage.mockReturnValue(
      "You have already applied to this job.",
    );

    await expect(applyToJobAction({ jobId: "job-1", answers: {} })).resolves.toEqual({
      ok: false,
      error: "You have already applied to this job.",
    });
  });

  it("asks for a session before anything else", async () => {
    mocks.cookies.mockResolvedValue({ get: () => undefined });

    const result = await applyToJobAction({ jobId: "job-1", answers: {} });

    expect(result).toEqual({ ok: false, error: "unauthorized" });
    expect(mocks.createApplication).not.toHaveBeenCalled();
  });
});
