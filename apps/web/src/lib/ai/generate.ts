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

type Download = NonNullable<Parameters<typeof sdk.generateText>[0]["experimental_download"]>;

/**
 * Without this the SDK fetches the address of a file in a message by itself,
 * outside the protected connection (`safeAiFetch`), and the address can come
 * from whoever wrote the message. Files are always sent with their content.
 */
const inlineFilesOnly: Download = (requests) =>
  Promise.all(
    requests.map(async ({ url }) => {
      if (url.protocol !== "data:") throw new Error("Files in AI messages must carry their content, not an address.");
      const response = await fetch(url);
      return {
        data: new Uint8Array(await response.arrayBuffer()),
        mediaType: response.headers.get("content-type") ?? undefined,
      };
    }),
  );

function scrubbed<F>(call: () => F): F {
  return (async (...args: unknown[]) => {
    try {
      return await (call() as (...args: unknown[]) => PromiseLike<unknown>)(...args);
    } catch (error) {
      throw scrubAiError(error);
    }
  }) as unknown as F;
}

export const generateText = scrubbed(
  () =>
    ((options: Parameters<typeof sdk.generateText>[0]) =>
      sdk.generateText({ ...options, experimental_download: inlineFilesOnly })) as typeof sdk.generateText,
);
export const embed = scrubbed(() => sdk.embed);

/**
 * A stream reports its failure through `onError`. The SDK prints it to the
 * console when nobody listens, so somebody always does here.
 */
export const streamText = ((options: Parameters<typeof sdk.streamText>[0]) => {
  const { onError } = options;
  return sdk.streamText({
    ...options,
    experimental_download: inlineFilesOnly,
    onError: (event) => {
      scrubAiError(event.error);
      if (onError) return onError(event);
      log.error(event.error, "ai stream failed");
    },
  });
}) as typeof sdk.streamText;
