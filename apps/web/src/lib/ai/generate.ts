import "server-only";

import * as sdk from "ai";

import { createLogger } from "@/lib/logger";

import { scrubAiError } from "./scrub-error";

/**
 * The only door to the AI SDK's calls. Its errors carry the whole request and
 * the answer, which hold candidate data, so they are emptied before anything
 * can print, store or send them. Import these from here, never from "ai": a
 * test enforces it.
 */

const log = createLogger("ai");

function scrubbed<F>(call: () => F): F {
  return (async (...args: unknown[]) => {
    try {
      return await (call() as (...args: unknown[]) => PromiseLike<unknown>)(...args);
    } catch (error) {
      throw scrubAiError(error);
    }
  }) as unknown as F;
}

export const generateText = scrubbed(() => sdk.generateText);
export const embed = scrubbed(() => sdk.embed);

/**
 * A stream reports its failure through `onError`. The SDK prints it to the
 * console when nobody listens, so somebody always does here.
 */
export const streamText = ((options: Parameters<typeof sdk.streamText>[0]) => {
  const { onError } = options;
  return sdk.streamText({
    ...options,
    onError: (event) => {
      scrubAiError(event.error);
      if (onError) return onError(event);
      log.error(event.error, "ai stream failed");
    },
  });
}) as typeof sdk.streamText;
