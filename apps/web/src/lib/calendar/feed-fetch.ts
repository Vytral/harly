import "server-only";

import { safeFetchHttp } from "@/lib/ssrf";

/**
 * Downloads a private calendar address. The address is a secret, so nothing
 * here logs it, and every failure is a code: network errors name the host.
 */

export type FeedErrorCode =
  | "invalid_url"
  | "blocked_address"
  | "unreachable"
  | "rejected"
  | "too_large";

export class FeedError extends Error {
  constructor(readonly code: FeedErrorCode) {
    super(code);
    this.name = "FeedError";
  }
}

export const MAX_FEED_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 5_000;
const MAX_REDIRECTS = 5;
const MAX_URL_LENGTH = 2_000;

export type FeedValidators = { etag: string | null; lastModified: string | null };
export type FeedResponse =
  | { status: "not_modified" }
  | { status: "ok"; text: string; validators: FeedValidators };

/** Operators with a calendar server on their own network opt in. */
const privateAllowed = () => process.env.HARLY_ALLOW_PRIVATE_CALENDAR_FEEDS === "true";

/** The Workers runtime cannot pin a connection to a checked address. */
export const feedsSupported = () => process.env.HARLY_WORKERS_RUNTIME !== "1";

/** `webcal:` is how calendar apps hand these addresses out. */
export function normalizeFeedUrl(value: string): string {
  const trimmed = value.trim().replace(/^webcals?:\/\//i, "https://");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new FeedError("invalid_url");
  }
  const secure = url.protocol === "https:" || (url.protocol === "http:" && privateAllowed());
  if (!secure || url.username || url.password || url.href.length > MAX_URL_LENGTH) {
    throw new FeedError("invalid_url");
  }
  url.hash = "";
  return url.href;
}

async function readCapped(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (declared > MAX_FEED_BYTES) {
    await response.body?.cancel();
    throw new FeedError("too_large");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_FEED_BYTES) {
      await reader.cancel();
      throw new FeedError("too_large");
    }
    chunks.push(value);
  }
  const whole = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    whole.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(whole);
}

async function download(address: string, validators: FeedValidators | null, signal: AbortSignal) {
  const headers: Record<string, string> = {
    accept: "text/calendar, text/plain;q=0.5, */*;q=0.1",
    "accept-encoding": "identity",
    "user-agent": "Harly-Calendar/1.0",
  };
  if (validators?.etag) headers["if-none-match"] = validators.etag;
  if (validators?.lastModified) headers["if-modified-since"] = validators.lastModified;

  let current = address;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    // Each hop is resolved, checked and pinned again.
    const response = await safeFetchHttp(current, { headers, signal }, privateAllowed());
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location) throw new FeedError("rejected");
      current = normalizeFeedUrl(new URL(location, current).href);
      continue;
    }
    if (response.status === 304 && validators) return { status: "not_modified" as const };
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new FeedError(response.status >= 500 || response.status === 429 ? "unreachable" : "rejected");
    }
    return {
      status: "ok" as const,
      text: await readCapped(response),
      validators: {
        etag: response.headers.get("etag"),
        lastModified: response.headers.get("last-modified"),
      },
    };
  }
  throw new FeedError("rejected");
}

export async function fetchFeed(
  url: string,
  validators: FeedValidators | null = null,
): Promise<FeedResponse> {
  if (!feedsSupported()) throw new FeedError("unreachable");
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  // Name resolution takes no signal of its own.
  const expired = new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(new FeedError("unreachable")), { once: true });
  });
  try {
    return await Promise.race([download(normalizeFeedUrl(url), validators, signal), expired]);
  } catch (error) {
    if (error instanceof FeedError) throw error;
    const blocked = error instanceof Error && /blocked/i.test(error.message);
    throw new FeedError(blocked ? "blocked_address" : "unreachable");
  }
}
