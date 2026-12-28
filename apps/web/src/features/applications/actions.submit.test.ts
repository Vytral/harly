import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createPublicApplication: vi.fn(),
  promised: vi.fn(),
  getContext: vi.fn(),
  parse: vi.fn(),
  select: vi.fn(),
}));

vi.mock("@/features/applications/response-promise", () => ({ promisedResponseDays: mocks.promised }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("drizzle-orm", () => ({ eq: vi.fn() }));
vi.mock("@harly/db", () => ({
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => mocks.select() }) }) }),
  },
  workspaceSettings: { legalConfigured: "legalConfigured", organizationId: "organizationId" },
}));
vi.mock("@harly/config", () => ({ isDemoMode: () => false }));
vi.mock("@/features/applications/data", () => ({
  createPublicApplication: mocks.createPublicApplication,
  getPublicJobApplicationContext: mocks.getContext,
}));
vi.mock("@/features/applications/drafts/submitted", () => ({ clearDraftsAfterSubmit: vi.fn() }));
vi.mock("@/features/applications/throttle", () => ({ enforceApplyThrottles: vi.fn(async () => undefined) }));
vi.mock("@/lib/captcha", () => ({ CAPTCHA_RESPONSE_FIELDS: [], verifyCaptchaToken: vi.fn(async () => true) }));
vi.mock("@/lib/honeypot", () => ({ HONEYPOT_FIELD: "_hp", isHoneypotTripped: () => false }));
vi.mock("@/server/api/ratelimit", () => ({ clientIp: () => "203.0.113.5", enforceRateLimit: vi.fn(async () => undefined) }));
vi.mock("@/lib/validations/applications", () => ({
  createApplicationFormSchema: () => ({ safeParse: () => ({ success: true, data: mocks.parse() }) }),
  createCandidateEducationEntrySchema: () => ({}),
  createCandidateExperienceEntrySchema: () => ({}),
  validateApplicationQuestionAnswers: () => ({}),
}));
vi.mock("@/lib/storage", () => ({ storage: {} }));
vi.mock("@/lib/resume/extract-text", () => ({ extractResumeText: vi.fn() }));
vi.mock("@/lib/storage-validation", () => ({ isWorkspaceStorageKey: () => true, maxResumeFileSize: 1 }));
vi.mock("@/lib/ai/config", () => ({ getWorkspaceAiConfig: vi.fn() }));
vi.mock("@/lib/ai/surfaces/parse-resume", () => ({ parseResumeWithAI: vi.fn() }));
vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});
vi.mock("@/features/applications/resume-autofill", () => ({ extractResumeAutofillFields: vi.fn() }));
vi.mock("@/i18n/server", () => ({
  getLocale: async () => "en",
  getTranslations: async () => (key: string) => key,
}));

import { normalizeJobApplicationConfig } from "@/features/jobs/config";

import { submitApplicationAction } from "./actions";
import { formVersion } from "./drafts/content";

const form = () => {
  const data = new FormData();
  data.set("email", "ada@example.com");
  return data;
};

describe("submitApplicationAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getContext.mockResolvedValue({
      workspaceId: "ws-1",
      keywords: [],
      applicationConfig: { questions: [], legalConfigured: false },
    });
    mocks.parse.mockReturnValue({ email: "ada@example.com", questionAnswers: {} });
    mocks.select.mockReturnValue([]);
    mocks.promised.mockResolvedValue(null);
  });

  it.each(["alreadyApplied", "duplicateApplication"])(
    "answers %s exactly like a first application, so the form is not an applied-email oracle",
    async (code) => {
      mocks.createPublicApplication.mockResolvedValue({ ok: false, code, message: "x" });
      const result = await submitApplicationAction({ jobSlug: "engineer" }, { status: "idle" }, form());
      expect(result).toEqual({ status: "success", message: "received" });
    },
  );

  it("adds the response time where one is set, the same for a repeated application", async () => {
    mocks.promised.mockResolvedValue(7);
    const answers = [];
    for (const outcome of [{ ok: true, candidateId: "c" }, { ok: false, code: "alreadyApplied", message: "x" }]) {
      mocks.createPublicApplication.mockResolvedValueOnce(outcome);
      answers.push(await submitApplicationAction({ jobSlug: "engineer" }, { status: "idle" }, form()));
    }
    expect(answers).toEqual([
      { status: "success", message: "received replyWithin" },
      { status: "success", message: "received replyWithin" },
    ]);
  });

  it("creates nothing when the form changed since the page was opened", async () => {
    mocks.getContext.mockResolvedValue({
      workspaceId: "ws-1",
      keywords: [],
      applicationConfig: { ...normalizeJobApplicationConfig({}), consentText: "v2" },
    });
    const data = form();
    data.set("formVersion", formVersion(normalizeJobApplicationConfig({}), "v1"));
    const result = await submitApplicationAction({ jobSlug: "engineer" }, { status: "idle" }, data);
    expect(result).toEqual({ status: "error", message: "formChanged" });
    expect(mocks.createPublicApplication).not.toHaveBeenCalled();
  });

  it("still reports failures an applicant can act on", async () => {
    mocks.createPublicApplication.mockResolvedValue({ ok: false, code: "resumeRequired", message: "x" });
    const result = await submitApplicationAction({ jobSlug: "engineer" }, { status: "idle" }, form());
    expect(result).toEqual({ status: "error", message: "failures.resumeRequired" });
  });
});
