import { APICallError, generateText, type LanguageModel } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createXai } from "@ai-sdk/xai";
import { beforeEach, describe, expect, it, vi } from "vitest";

const record = vi.hoisted(() => ({ success: vi.fn(async () => undefined), failure: vi.fn(async () => undefined) }));
vi.mock("@/features/integrations/health/repository", () => ({
  recordIntegrationSuccess: record.success,
  recordIntegrationFailure: record.failure,
}));

import { withAiHealth } from "./health";

// The provider packages move to newer model versions on their own; health must follow.
const fetch = async () => new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 });
const models: Record<string, LanguageModel> = {
  openai: createOpenAI({ apiKey: "test", fetch })("gpt-test"),
  anthropic: createAnthropic({ apiKey: "test", fetch })("claude-test"),
  google: createGoogleGenerativeAI({ apiKey: "test", fetch })("gemini-test"),
  xai: createXai({ apiKey: "test", fetch })("grok-test"),
};

describe("provider health with the installed provider packages", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(Object.keys(models))("records a rejected key of %s", async (name) => {
    const model = withAiHealth(models[name]!, "workspace-1");
    await expect(generateText({ model, prompt: "hi", maxRetries: 0 })).rejects.toSatisfy(APICallError.isInstance);
    expect(record.failure).toHaveBeenCalledWith("workspace-1", "ai", expect.objectContaining({ statusCode: 401 }), { forceState: undefined });
  });
});
