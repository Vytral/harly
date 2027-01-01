import { generateText, streamText } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const record = vi.hoisted(() => ({
  success: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
  failure: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
}));
vi.mock("@/features/integrations/health/repository", () => ({
  recordIntegrationSuccess: record.success,
  recordIntegrationFailure: record.failure,
}));
// The monthly limit needs a database, and is not what is tested here.
vi.mock("./budget", () => ({ reserveAiTokens: async () => null, settleAiTokens: vi.fn(), releaseAiTokens: vi.fn() }));
vi.mock("./usage", () => ({ recordAiUsage: vi.fn() }));
const answer = vi.hoisted(() => ({ respond: (): Response => new Response("{}") }));
vi.mock("./safe-fetch", () => {
  const safeAiFetch = async () => answer.respond();
  return { safeAiFetch, providerFetch: () => safeAiFetch };
});
vi.mock("./provider-tools", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  xaiCompatibleFetch: async () => answer.respond(),
}));

import { embedText } from "./embeddings";
import { AI_PROVIDERS, getProvider, type AiModelConfig } from "./providers";
import { getModel } from "./registry";

const KEY = "sk-test-0123456789-not-a-real-key";
const RESUME = "Casey Example lives at 1 Test Street";

const config = (provider: string): AiModelConfig =>
  ({
    provider,
    modelId: "model-x",
    apiKey: KEY,
    // Azure and self-hosted models have no address of their own. Nothing leaves this process.
    baseUrl: { azure: "https://example.openai.azure.com/openai/v1" }[provider] ?? (getProvider(provider as never)?.requiresBaseUrl ? "https://ai.example.test/v1" : undefined),
    healthWorkspaceId: "workspace-1",
  }) as AiModelConfig;

/** Every provider quotes the key and the prompt back, as some do. */
const refuse = (status: number, error: Record<string, unknown>) => () =>
  new Response(JSON.stringify({ error: { message: `Bad key ${KEY} for: ${RESUME}`, ...error } }), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("AI health with every supported provider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("HARLY_ALLOW_LOCAL_LLM", "1");
  });
  afterEach(() => vi.unstubAllEnvs());

  // The provider packages move to newer model versions on their own; health must follow.
  it.each(AI_PROVIDERS.map((provider) => provider.id))("records a refused call of %s, without key or prompt", async (id) => {
    answer.respond = refuse(401, { code: "invalid_api_key", type: "authentication_error" });
    await expect(generateText({ model: getModel(config(id)), prompt: RESUME, maxRetries: 0 })).rejects.toThrow();

    expect(record.failure).toHaveBeenCalledTimes(1);
    const [workspaceId, integration, , options] = record.failure.mock.calls[0]!;
    expect([workspaceId, integration]).toEqual(["workspace-1", "ai"]);
    const { message } = options as { message: string };
    expect(message).toContain("HTTP 401");
    expect(message).not.toContain(KEY);
    expect(message).not.toContain("Casey");
  });

  it("records a refused stream", async () => {
    answer.respond = refuse(404, { code: "model_not_found" });
    const { textStream } = streamText({ model: getModel(config("openai")), prompt: RESUME, maxRetries: 0, onError: () => undefined });
    await (async () => {
      for await (const _ of textStream) void _;
    })().catch(() => undefined);
    expect(record.failure).toHaveBeenCalled();
    for (const call of record.failure.mock.calls) {
      expect(call[3]).toMatchObject({ forceState: "error", message: "The AI provider answered HTTP 404 (model_not_found)" });
    }
  });

  it("says nothing about the chosen model when an embedding is refused or works, as it uses another model", async () => {
    answer.respond = refuse(403, { code: "insufficient_permissions" });
    await expect(embedText(config("openai"), RESUME)).rejects.toThrow();
    answer.respond = () =>
      Response.json({ object: "list", model: "m", data: [{ object: "embedding", index: 0, embedding: [0.1] }], usage: { prompt_tokens: 1, total_tokens: 1 } });
    await expect(embedText(config("openai"), RESUME)).resolves.toEqual([0.1]);
    expect(record.failure).not.toHaveBeenCalled();
    expect(record.success).not.toHaveBeenCalled();
  });
});
