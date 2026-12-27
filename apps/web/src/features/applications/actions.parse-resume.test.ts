import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  aiConfig: vi.fn(),
  fakeModel: vi.fn(),
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@harly/db", () => ({ db: {}, workspaceSettings: {} }));
vi.mock("@harly/config", () => ({ isDemoMode: () => false }));
vi.mock("@/features/applications/data", () => ({
  createPublicApplication: vi.fn(),
  getPublicJobApplicationContext: async () => ({ workspaceId: "ws", keywords: [] }),
}));
vi.mock("@/features/applications/drafts/submitted", () => ({ clearDraftsAfterSubmit: vi.fn() }));
vi.mock("@/features/applications/throttle", () => ({ enforceApplyThrottles: vi.fn() }));
vi.mock("@/features/compliance/self-id-store", () => ({ recordSelfIdentification: vi.fn() }));
vi.mock("@/lib/captcha", () => ({ CAPTCHA_RESPONSE_FIELDS: [], verifyCaptchaToken: vi.fn() }));
vi.mock("@/server/api/ratelimit", () => ({ clientIp: () => "203.0.113.5", enforceRateLimit: vi.fn() }));
vi.mock("@/lib/storage", () => ({ storage: { read: async () => Buffer.from("text") } }));
vi.mock("@/lib/resume/extract-text", () => ({ extractResumeText: async () => ({ text: "Ada Lovelace ada@example.test" }) }));
vi.mock("@/lib/resume/json-resume", () => ({ parseJsonResume: () => null, jsonResumeToAutofillFields: vi.fn() }));
vi.mock("@/lib/ai/config", () => ({ getWorkspaceAiConfig: mocks.aiConfig }));
vi.mock("@/lib/ai/surfaces/parse-resume", () => ({ parseResumeWithAI: mocks.fakeModel }));
vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});
vi.mock("@/i18n/server", () => ({ getLocale: async () => "en", getTranslations: async () => (key: string) => key }));

import { parseResumeAction } from "./actions";

const input = { key: "workspaces/ws/resumes/a/cv.txt", fileName: "cv.txt", jobSlug: "engineer" };

describe("who reads a resume on the apply form", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.aiConfig.mockResolvedValue({ provider: "fake", modelId: "fake" });
    mocks.fakeModel.mockResolvedValue({ firstName: "Ada" });
  });

  it("says an AI provider read it", async () => {
    expect(await parseResumeAction(input)).toMatchObject({ ok: true, readBy: "ai" });
    expect(mocks.fakeModel).toHaveBeenCalledOnce();
  });

  it("sends nothing to a provider when the person says so", async () => {
    expect(await parseResumeAction({ ...input, withoutAi: true })).toMatchObject({ ok: true, readBy: "rules" });
    expect(mocks.aiConfig).not.toHaveBeenCalled();
    expect(mocks.fakeModel).not.toHaveBeenCalled();
  });

  it("is the same without a provider, and when the provider fails", async () => {
    mocks.aiConfig.mockResolvedValue(null);
    expect(await parseResumeAction(input)).toMatchObject({ ok: true, readBy: "rules" });
    mocks.aiConfig.mockResolvedValue({ provider: "fake", modelId: "fake" });
    mocks.fakeModel.mockRejectedValue(new Error("down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await parseResumeAction(input)).toMatchObject({ ok: true, readBy: "rules" });
  });
});
