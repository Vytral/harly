import "server-only";

import { WebClient } from "@slack/web-api";

export const SLACK_REQUEST_TIMEOUT_MS = 10_000;

/**
 * The SDK defaults to no timeout, ten retries over half an hour and sleeping
 * through `Retry-After` inside the call. Every caller here answers a request
 * with a deadline, and queued messages are retried by `slack_deliveries`.
 */
export function createSlackClient(token: string, timeoutMs = SLACK_REQUEST_TIMEOUT_MS): WebClient {
  return new WebClient(token, {
    timeout: timeoutMs,
    retryConfig: { retries: 0 },
    rejectRateLimitedCalls: true,
  });
}
