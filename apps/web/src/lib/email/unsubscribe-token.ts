import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { emailTranslator } from "@harly/emails";

import { escapeHtml } from "@/features/email-templates/interpolate";
import { getHarlyPublicOrigin } from "@/lib/public-origin";

const CONTEXT = "email-unsubscribe:v1";

function secret(): string {
  const value = process.env.BETTER_AUTH_SECRET;
  if (!value) throw new Error("BETTER_AUTH_SECRET is required to sign unsubscribe links.");
  return value;
}

function sign(payload: string): string {
  return createHmac("sha256", secret()).update(`${CONTEXT}:${payload}`).digest("base64url");
}

/**
 * Opaque token naming one address in one workspace. It carries no expiry on
 * purpose: an unsubscribe link in an old email must keep working.
 */
export function createUnsubscribeToken(input: { workspaceId: string; email: string }): string {
  const payload = Buffer.from(
    JSON.stringify({ w: input.workspaceId, e: input.email.trim().toLowerCase() }),
  ).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function verifyUnsubscribeToken(
  token: string,
): { workspaceId: string; email: string } | null {
  const [payload, signature, ...rest] = token.split(".");
  if (!payload || !signature || rest.length > 0) return null;
  const expected = Buffer.from(sign(payload));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      w?: unknown;
      e?: unknown;
    };
    if (typeof parsed.w !== "string" || typeof parsed.e !== "string" || !parsed.e) return null;
    return { workspaceId: parsed.w, email: parsed.e };
  } catch {
    return null;
  }
}

export function unsubscribeUrl(input: { workspaceId: string; email: string }): string {
  return `${getHarlyPublicOrigin()}/api/webhooks/email-unsubscribe?token=${createUnsubscribeToken(input)}`;
}

/** RFC 8058 one-click headers. Gmail and Apple Mail show their own unsubscribe button. */
export function unsubscribeHeaders(input: {
  workspaceId: string;
  email: string;
}): Record<string, string> {
  return {
    "List-Unsubscribe": `<${unsubscribeUrl(input)}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

/**
 * The visible unsubscribe link at the foot of a bulk or automated email, in the
 * recipient's language. Mail apps show their own button from the headers; this
 * is for people reading the message itself.
 */
export function unsubscribeFooterHtml(input: {
  workspaceId: string;
  email: string;
  locale?: string | null;
}): string {
  const label = emailTranslator(input.locale)("common.unsubscribe");
  return `<p><a href="${escapeHtml(unsubscribeUrl(input))}">${escapeHtml(label)}</a></p>`;
}
