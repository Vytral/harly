import { NextResponse } from "next/server";

import {
  clientIp,
  enforceRateLimit,
  rateLimitResultFromError,
} from "@/server/api/ratelimit";

export class BodyTooLargeError extends Error {}

/** Read the body as text, giving up as soon as it passes `limit` bytes. */
export async function readBodyWithLimit(request: Request, limit: number): Promise<string> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) throw new BodyTooLargeError();
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new BodyTooLargeError();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
}

/**
 * Per-IP throttle for unauthenticated inbound webhooks, applied before any
 * database lookup or body read. Returns a 429 response when the caller is over
 * budget, otherwise null.
 */
export async function rateLimitWebhookIp(
  request: Request,
  name: string,
  options: { limit: number; windowMs: number } = { limit: 300, windowMs: 60_000 },
): Promise<NextResponse | null> {
  try {
    await enforceRateLimit(`webhook:${name}:${clientIp(request)}`, options);
    return null;
  } catch (error) {
    const result = rateLimitResultFromError(error);
    if (!result) throw error;
    const retryAfter = Math.max(1, Math.ceil((result.resetAt - Date.now()) / 1000));
    return NextResponse.json(
      { error: "Too many requests." },
      { status: 429, headers: { "Retry-After": String(retryAfter) } },
    );
  }
}
