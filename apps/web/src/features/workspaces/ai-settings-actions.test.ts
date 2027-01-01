import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  getWorkspaceAiConfig: vi.fn(),
  getWorkspaceAiStatus: vi.fn(),
  generateText: vi.fn(),
  insertValues: vi.fn(),
  getProviderModels: vi.fn(),
  clearIntegrationHealth: vi.fn(),
}));
vi.mock("@/features/integrations/health/repository", () => ({
  clearIntegrationHealth: mocks.clearIntegrationHealth,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/demo/assert-not-demo", () => ({ assertNotDemo: vi.fn() }));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: mocks.requirePermission,
}));
vi.mock("@/lib/crypto", () => ({
  encryptSecret: (value: string) => ({ ciphertext: `enc:${value}`, iv: "iv", tag: "tag" }),
  isEncryptionConfigured: () => true,
}));
vi.mock("@/lib/ai/config", () => ({
  getWorkspaceAiConfig: mocks.getWorkspaceAiConfig,
  getWorkspaceAiStatus: mocks.getWorkspaceAiStatus,
}));
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: mocks.generateText,
}));
vi.mock("@/lib/ai/metered", () => ({ meteredModel: () => "model" }));
vi.mock("@/lib/ai/models-catalog", () => ({ getProviderModels: mocks.getProviderModels }));
vi.mock("@harly/db", () => ({
  db: {
    insert: () => ({
      values: (v: unknown) => {
        mocks.insertValues(v);
        return { onConflictDoUpdate: async () => undefined };
      },
    }),
  },
  organization: {},
  workspaceSettings: { organizationId: "organizationId" },
}));

import {
  listProviderModelsAction,
  saveAiSettingsAction,
  testAiConnectionAction,
} from "./ai-settings-actions";

vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.HARLY_ALLOW_LOCAL_LLM;
  mocks.requirePermission.mockResolvedValue({ organization: { id: "org-1" }, user: { id: "user-1" } });
  mocks.getWorkspaceAiStatus.mockResolvedValue({ hasApiKey: false, provider: null });
  mocks.getWorkspaceAiConfig.mockResolvedValue(null);
  mocks.generateText.mockResolvedValue({ text: "OK", output: { reply: "OK" } });
});

describe("saveAiSettingsAction", () => {
  it("stores a custom endpoint for OpenAI-compatible providers", async () => {
    const result = await saveAiSettingsAction({
      provider: "openai-compatible",
      modelId: "my-model",
      apiKey: "k",
      baseUrl: "https://gateway.example.com/v1",
      enabled: true,
    });
    expect(result).toEqual({ ok: true });
    expect(mocks.insertValues).toHaveBeenCalledWith(
      expect.objectContaining({ aiBaseUrl: "https://gateway.example.com/v1", aiProvider: "openai-compatible" }),
    );
    // Failures recorded against the previous configuration are dropped.
    expect(mocks.clearIntegrationHealth).toHaveBeenCalledWith("org-1", "ai", { keepNotice: true });
  });

  it("returns the host error to the UI for a foreign host on a hosted provider", async () => {
    const result = await saveAiSettingsAction({
      provider: "openai",
      modelId: "gpt-5.4-mini",
      apiKey: "k",
      baseUrl: "https://evil.example.com/v1",
      enabled: true,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Host not allowed for OpenAI/);
  });

  it("explains how to enable local servers", async () => {
    const result = await saveAiSettingsAction({
      provider: "ollama",
      modelId: "llama3.1",
      baseUrl: "http://localhost:11434/v1",
      enabled: true,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/HARLY_ALLOW_LOCAL_LLM=1/);
  });

  it("saves keyless providers with a placeholder key once local is allowed", async () => {
    process.env.HARLY_ALLOW_LOCAL_LLM = "1";
    const result = await saveAiSettingsAction({
      provider: "ollama",
      modelId: "llama3.1",
      baseUrl: "http://localhost:11434/v1",
      enabled: true,
    });
    expect(result.ok).toBe(true);
    expect(mocks.insertValues).toHaveBeenCalledWith(
      expect.objectContaining({ aiApiKeyCiphertext: "enc:no-key" }),
    );
  });

  it("validates Ollama's implicit localhost endpoint before saving", async () => {
    const settings = { provider: "ollama", modelId: "llama3.1", enabled: true };
    const blocked = await saveAiSettingsAction(settings);
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toMatch(/HARLY_ALLOW_LOCAL_LLM=1/);
    expect(mocks.insertValues).not.toHaveBeenCalled();
    process.env.HARLY_ALLOW_LOCAL_LLM = "1";
    await expect(saveAiSettingsAction(settings)).resolves.toEqual({ ok: true });
  });

  it("does not reuse a stored key for a different provider", async () => {
    mocks.getWorkspaceAiStatus.mockResolvedValue({ hasApiKey: true, provider: "openai" });
    const result = await saveAiSettingsAction({
      provider: "groq",
      modelId: "llama-3.3-70b-versatile",
      enabled: true,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Groq API key/);
  });

  it("requires an endpoint for Azure and the generic provider", async () => {
    const result = await saveAiSettingsAction({
      provider: "azure",
      modelId: "dep",
      apiKey: "k",
      enabled: true,
    });
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/endpoint/i) });
  });
});

describe("testAiConnectionAction", () => {
  it("tests through the custom endpoint", async () => {
    let seenModel: unknown;
    mocks.generateText.mockImplementation(async ({ model }: { model: unknown }) => {
      seenModel = model;
      return { text: "OK", output: { reply: "OK" } };
    });
    const result = await testAiConnectionAction({
      provider: "openai-compatible",
      modelId: "m",
      apiKey: "k",
      baseUrl: "https://gateway.example.com/v1",
    });
    expect(result).toEqual({ ok: true });
    expect(seenModel).toBeTruthy();
  });

  it("surfaces validation errors instead of silently using the default endpoint", async () => {
    const result = await testAiConnectionAction({
      provider: "anthropic",
      modelId: "claude-sonnet-5",
      apiKey: "k",
      baseUrl: "https://proxy.example.com",
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Host not allowed for Anthropic/);
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it("does not reuse the stored key of another provider", async () => {
    mocks.getWorkspaceAiConfig.mockResolvedValue({ provider: "openai", apiKey: "stored" });
    const result = await testAiConnectionAction({ provider: "groq", modelId: "m" });
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/Groq API key/) });
  });

  it("fails when the model answers text but rejects structured output", async () => {
    mocks.generateText
      .mockResolvedValueOnce({ text: "OK" })
      .mockRejectedValueOnce(new Error("tool_choice any is not supported with this model"));
    const result = await testAiConnectionAction({
      provider: "anthropic",
      modelId: "claude-sonnet-5-5",
      apiKey: "k",
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/structured output failed/);
    expect(result.error).toMatch(/tool_choice/);
    expect(mocks.generateText).toHaveBeenCalledTimes(2);
    expect(mocks.generateText.mock.calls[1]![0]).toHaveProperty("output");
  });

  it("redacts the key from provider errors", async () => {
    mocks.generateText.mockRejectedValue(new Error("bad key super-secret-key-123"));
    const result = await testAiConnectionAction({ provider: "groq", modelId: "m", apiKey: "super-secret-key-123" });
    expect(result.error).not.toContain("super-secret-key-123");
  });
});

describe("listProviderModelsAction", () => {
  it("maps the models.dev provider and returns its source", async () => {
    mocks.getProviderModels.mockResolvedValue({
      models: [{ id: "m1", name: "M1", toolCall: true }],
      source: "live",
      fetchedAt: "2026-11-07T00:00:00.000Z",
    });
    const result = await listProviderModelsAction({ provider: "fireworks" });
    expect(mocks.getProviderModels).toHaveBeenCalledWith("fireworks-ai", { forceRefresh: undefined });
    expect(result.source).toBe("live");
    expect(result.models[0]).toMatchObject({ id: "m1", fromCatalog: true });
  });

  it("falls back to the built-in list when the catalog fails or is empty", async () => {
    mocks.getProviderModels.mockRejectedValue(new Error("offline"));
    const result = await listProviderModelsAction({ provider: "groq" });
    expect(result.source).toBe("builtin");
    expect(result.models.map((m) => m.id)).toContain("llama-3.3-70b-versatile");
  });
});

describe("on Cloudflare Workers", () => {
  beforeEach(() => vi.stubEnv("HARLY_WORKERS_RUNTIME", "1"));
  afterEach(() => vi.unstubAllEnvs());

  const input = { modelId: "m", apiKey: "key", enabled: true };

  it.each([
    ["a provider with no official endpoint", { provider: "azure", baseUrl: "https://team.openai.azure.com/openai/v1" }, "Azure OpenAI can't be used"],
    ["a local server", { provider: "ollama" }, "can't be used"],
    ["a custom endpoint", { provider: "openai", baseUrl: "https://api.openai.com/proxy/v1" }, "Custom endpoints can't be used"],
  ])("neither saves nor tests %s", async (_, settings, message) => {
    for (const result of [
      await saveAiSettingsAction({ ...input, ...settings }),
      await testAiConnectionAction({ ...input, ...settings }),
    ]) {
      expect(result).toMatchObject({ ok: false, error: expect.stringContaining(message) });
    }
    expect(mocks.insertValues).not.toHaveBeenCalled();
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it("saves a listed provider with its official endpoint", async () => {
    await expect(saveAiSettingsAction({ ...input, provider: "anthropic" })).resolves.toEqual({ ok: true });
  });
});
