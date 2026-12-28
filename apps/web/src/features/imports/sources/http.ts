import "server-only";

import { safeFetchHttp } from "@/lib/ssrf";

/**
 * One request to a source system. Nothing here sleeps for long or retries:
 * the engine decides, so a rate limit is waited out between scheduler ticks
 * instead of holding a request or a lease open.
 */

export type ProviderErrorKind =
  /** The credential was refused. */
  | "auth"
  /** Try again later: rate limit, 5xx, network. */
  | "transient"
  /** The stored cursor was refused; the listing restarts. */
  | "cursor"
  /** This record no longer exists at the source. */
  | "gone"
  | "fatal";

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly kind: ProviderErrorKind = "fatal",
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export const REQUEST_TIMEOUT_MS = 15_000;

export type Sleep = (delayMs: number) => Promise<void>;

export function sleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

/** Sliding window: at most `perWindow` requests in any `windowMs`. */
export function createRequestLimiter(perWindow = 9, windowMs = 10_000, sleepImpl: Sleep = sleep) {
  const times: number[] = [];
  return async function acquire(): Promise<void> {
    for (;;) {
      const now = Date.now();
      while (times[0] !== undefined && times[0] <= now - windowMs) times.shift();
      if (times.length < perWindow) {
        times.push(now);
        return;
      }
      await sleepImpl(Math.max(50, (times[0] ?? now) + windowMs - now + 50));
    }
  };
}

/** Parses a Retry-After header, supporting both delta-seconds and HTTP-date. */
export function retryAfterMs(response: Response): number | null {
  const value = response.headers.get("retry-after")?.trim();
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : null;
}

/** Every address an adapter may call. Cursors come from the provider. */
function isProviderAddress({ hostname: host, pathname }: URL): boolean {
  if (PROVIDER_HOSTS.has(host)) return true;
  // Workable's documented next page is on its own name, under the account path.
  if (host === "www.workable.com") return pathname.startsWith("/spi/v3/accounts/");
  const account = /^([a-z0-9-]+)\.workable\.com$/.exec(host)?.[1];
  return account !== undefined && !WORKABLE_OWN_NAMES.has(account);
}

/**
 * Names under workable.com that are Workable's own sites, not a customer's
 * account. The request carries the account's token, so it must only go to the
 * account.
 */
export const WORKABLE_OWN_NAMES: ReadonlySet<string> = new Set([
  "about", "api", "app", "apply", "assets", "blog", "careers", "cdn", "developers", "docs", "help",
  "jobs", "mail", "resources", "static", "status", "support", "www",
]);

const PROVIDER_HOSTS = new Set(["api.ashbyhq.com", "api.lever.co", "api.join.com", "auth.greenhouse.io", "harvest.greenhouse.io"]);

/**
 * Cloudflare Workers cannot pin a connection to a checked address. The hosts
 * above are fixed and no redirect is followed, so plain `fetch` is used there.
 */
const transport: typeof fetch = (input, init) =>
  process.env.HARLY_WORKERS_RUNTIME === "1" ? fetch(input, init) : safeFetchHttp(String(input), init);

/** `http(url, init)` resolves with any answer that is not worth retrying. */
export type ProviderHttp = (url: string, init?: RequestInit) => Promise<Response>;

export function createProviderHttp(
  provider: string,
  options: { acquire?: () => Promise<void>; fetchImpl?: typeof fetch } = {},
): ProviderHttp {
  return async (url, init = {}) => {
    const target = URL.canParse(url) ? new URL(url) : null;
    if (target?.protocol !== "https:" || target.port || target.username || target.password || !isProviderAddress(target)) {
      throw new ProviderError(`${provider} request failed.`);
    }
    // The pinned transport does not decompress. Adapters pass headers as a plain object.
    const headers = { ...(init.headers as Record<string, string> | undefined), "accept-encoding": "identity" };
    await options.acquire?.();
    let response: Response;
    try {
      response = await (options.fetchImpl ?? transport)(url, {
        ...init,
        headers,
        cache: "no-store",
        // A redirect would carry the credential to wherever it points. workerd
        // does not take "error", so it is read and refused below.
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new ProviderError(`${provider} request failed.`, "transient");
    }
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel();
      throw new ProviderError(`${provider} request failed.`, "transient");
    }
    if (response.status === 429 || response.status >= 500) {
      await response.body?.cancel();
      throw new ProviderError(
        `${provider} request failed (HTTP ${response.status}).`,
        "transient",
        retryAfterMs(response) ?? undefined,
      );
    }
    return response;
  };
}

/** A page of 500 records is a few megabytes. */
export const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;

/** The body as JSON, never more of it than `MAX_RESPONSE_BYTES`; an unreadable one is worth another try. */
export async function readJson(response: Response, provider: string): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    // A response without a body has no JSON in it either.
    const reader = response.body!.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(Buffer.concat(chunks).toString("utf8"));
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new ProviderError(`${provider} sent a response that is too large.`);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError(`${provider} request failed.`, "transient");
  }
}
