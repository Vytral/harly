import "server-only";

import { cosineSimilarity as aiCosineSimilarity } from "ai";
import { embed } from "@/lib/ai/generate";
import { createOpenAI } from "@ai-sdk/openai";

import { assertSafeAiBaseUrl } from "@/lib/ai/base-url";
import { providerFetch } from "@/lib/ai/safe-fetch";
import { meterCall, estimateTokens } from "@/lib/ai/metered";
import { runsOnWorkers, workersAiRefusal } from "@/lib/ai/official-endpoints";
import { getProvider, type AiModelConfig } from "@/lib/ai/providers";

/**
 * Semantic match needs one fixed embedding model shared across a workspace's
 * whole candidate/job corpus (mixing models would make vectors incomparable).
 * BYOK chat providers vary (Anthropic/Google/xAI don't expose embeddings via
 * the AI SDK the same way), so this only lights up when the workspace's
 * configured provider is OpenAI , same key, no separate credential to manage.
 */
export const EMBEDDING_MODEL_ID = "text-embedding-3-small";

export function supportsEmbeddings(
  config: AiModelConfig | null,
): config is AiModelConfig {
  return Boolean(config && getProvider(config.provider)?.supportsEmbeddings);
}

/**
 * Embed a single piece of text. Caps input to keep cost and latency bounded.
 * Not reported to the workspace's AI health, which is about the model it chose:
 * a key may allow one and not the other.
 */
export async function embedText(config: AiModelConfig, text: string): Promise<number[]> {
  assertSafeAiBaseUrl(config.provider, config.baseUrl);
  if (runsOnWorkers() && workersAiRefusal(config.provider, config.baseUrl)) {
    throw new Error("Embeddings cannot use this endpoint on Cloudflare Workers.");
  }
  const openai = createOpenAI({ apiKey: config.apiKey, baseURL: config.baseUrl, fetch: providerFetch(config.provider) });
  const value = text.slice(0, 8000);
  const meter = await meterCall(
    { ...config, modelId: EMBEDDING_MODEL_ID },
    { surface: "matching_embedding" },
    { promptTokens: estimateTokens(value), completionTokens: 0 },
  );
  let result;
  try {
    result = await embed({ model: openai.embeddingModel(EMBEDDING_MODEL_ID), value });
  } catch (error) {
    await meter.failed(error);
    throw error;
  }
  await meter.done({ promptTokens: result.usage?.tokens }, () => "");
  return result.embedding;
}

export const cosineSimilarity = aiCosineSimilarity;
