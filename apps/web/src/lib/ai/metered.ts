import "server-only";

import { wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";

import { releaseAiTokens, reserveAiTokens, settleAiTokens } from "./budget";
import type { AiModelConfig } from "./providers";
import { getModel } from "./registry";
import { recordAiUsage } from "./usage";
import { ESTIMATED_PREFIX } from "./usage-surfaces";

/** What a call is for, so it can be limited and accounted. */
export type AiUse = {
  surface: string;
  /** Default: the workspace the config was loaded for. */
  workspaceId?: string;
  jobId?: string;
  userId?: string;
  /**
   * Shared by the calls of one piece of work (an evaluation, a chat turn). The
   * limit is checked for the first; the rest are only counted, so nothing
   * started is torn in half.
   */
  grant?: AiGrant;
  /** Told the tokens of each call, and when they are stored. */
  onRecorded?: (tokens: number, stored: Promise<void>, estimated: boolean) => void;
};

export type AiGrant = { admitted: boolean };

/** Assumed answer length when a call sets no maximum. */
const ASSUMED_OUTPUT_TOKENS = 1_000;

/** Four characters a token. */
export function estimateTokens(value: unknown): number {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "");
  return Math.ceil(text.length / 4);
}

type StreamPart = Awaited<
  ReturnType<Parameters<NonNullable<LanguageModelMiddleware["wrapStream"]>>[0]["doStream"]>
>["stream"] extends ReadableStream<infer Part>
  ? Part
  : never;

type Tokens = { inputTokens?: { total?: number }; outputTokens?: { total?: number } };

/**
 * One model call: reserve, call, reconcile. Exposed for calls that are not
 * language models (embeddings).
 */
export async function meterCall(
  config: AiModelConfig,
  use: AiUse,
  estimate: { promptTokens: number; completionTokens: number },
) {
  const workspaceId = use.workspaceId ?? config.healthWorkspaceId;
  const base = {
    surface: use.surface,
    jobId: use.jobId,
    userId: use.userId,
    provider: config.provider,
    modelId: config.modelId,
  };
  const reservation = workspaceId
    ? await reserveAiTokens({ ...base, workspaceId, estimate, admitted: use.grant?.admitted })
    : null;
  if (use.grant) use.grant.admitted = true;

  return {
    /** The provider answered. A missing or empty report is estimated. */
    async done(reported: { promptTokens?: number; completionTokens?: number }, outputText: () => string) {
      const estimated = !reported.promptTokens && !reported.completionTokens;
      const tokens = estimated
        ? { promptTokens: estimate.promptTokens, completionTokens: estimateTokens(outputText()) }
        : { promptTokens: reported.promptTokens ?? 0, completionTokens: reported.completionTokens ?? 0 };
      const stored = reservation
        ? settleAiTokens(reservation.id, { surface: use.surface, ...tokens, estimated })
        : recordAiUsage({
            ...base,
            surface: estimated ? `${ESTIMATED_PREFIX}${use.surface}` : use.surface,
            workspaceId,
            ...tokens,
          });
      use.onRecorded?.(tokens.promptTokens + tokens.completionTokens, stored, estimated);
      await stored;
    },
    /** The call failed before the provider spent anything we can know of. */
    async failed(error: unknown) {
      // A cancelled or timed out call may well have been billed: keep counting it.
      const name = (error as { name?: string } | null)?.name;
      if (reservation && name !== "AbortError" && name !== "TimeoutError") {
        await releaseAiTokens(reservation.id);
      }
    },
  };
}

function budgetMiddleware(config: AiModelConfig, use: AiUse): LanguageModelMiddleware {
  const open = (params: { prompt: unknown; tools?: unknown; responseFormat?: unknown; maxOutputTokens?: number }) =>
    meterCall(config, use, {
      promptTokens: estimateTokens([params.prompt, params.tools, params.responseFormat]),
      completionTokens: Math.min(params.maxOutputTokens ?? ASSUMED_OUTPUT_TOKENS, ASSUMED_OUTPUT_TOKENS),
    });

  return {
    specificationVersion: "v4",
    wrapGenerate: async ({ doGenerate, params }) => {
      const meter = await open(params);
      let result;
      try {
        result = await doGenerate();
      } catch (error) {
        await meter.failed(error);
        throw error;
      }
      const usage = result.usage as Tokens | undefined;
      await meter.done(
        { promptTokens: usage?.inputTokens?.total, completionTokens: usage?.outputTokens?.total },
        () => JSON.stringify(result.content),
      );
      return result;
    },
    wrapStream: async ({ doStream, params }) => {
      const meter = await open(params);
      let result;
      try {
        result = await doStream();
      } catch (error) {
        await meter.failed(error);
        throw error;
      }
      let output = "";
      let usage: Tokens | undefined;
      const stream = result.stream.pipeThrough(
        new TransformStream<StreamPart, StreamPart>({
          transform(part, controller) {
            if (part.type === "text-delta" || part.type === "reasoning-delta" || part.type === "tool-input-delta") {
              output += part.delta;
            }
            if (part.type === "finish") usage = part.usage as Tokens;
            controller.enqueue(part);
          },
          async flush() {
            await meter.done(
              { promptTokens: usage?.inputTokens?.total, completionTokens: usage?.outputTokens?.total },
              () => output,
            );
          },
        }),
      );
      return { ...result, stream };
    },
  };
}

/** The workspace's model for one use. Every AI call goes through here. */
export function meteredModel(config: AiModelConfig, use: AiUse): LanguageModel {
  const model = getModel(config);
  // A stand-in without a generate method cannot be called, so cannot spend.
  if (typeof model !== "object" || !("doGenerate" in model)) return model;
  return wrapLanguageModel({ model, middleware: budgetMiddleware(config, use) });
}
