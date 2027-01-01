import "server-only";

import { createLogger } from "@/lib/logger";

const log = createLogger("shell");

/**
 * For what the frame shows but no page needs (counts, the bell): the caller
 * does not wait for it, and it never fails the request. Null when it cannot be
 * read, or takes so long that holding the response open is not worth it.
 */
export function secondary<T>(name: string, query: Promise<T>, timeoutMs = 10_000): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
  });
  return Promise.race([query, late])
    .catch((error: unknown) => {
      log.warn({ err: error, query: name }, "Secondary shell query failed");
      return null;
    })
    .finally(() => clearTimeout(timer));
}
