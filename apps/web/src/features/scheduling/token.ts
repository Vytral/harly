import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { isUuid } from "@/lib/is-uuid";
import { deriveSubkey } from "@/lib/derive-subkey";
import { getHarlyPublicOrigin } from "@/lib/public-origin";

/**
 * Booking links (contract R7): `<invitationId>.<HMAC(id:tokenVersion)>`. Nothing
 * secret is stored, so "resend" and "copy link" rebuild the same address, and
 * bumping `token_version` revokes every one already sent. Build it when it is
 * needed: never store it in a payload, a log or the audit trail.
 */

function signature(invitationId: string, tokenVersion: number): string {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET is required to sign booking links.");
  return createHmac("sha256", deriveSubkey(secret, "interview-invite"))
    .update(`${invitationId}:${tokenVersion}`)
    .digest("base64url");
}

export function invitationToken(invitationId: string, tokenVersion: number): string {
  return `${invitationId}.${signature(invitationId, tokenVersion)}`;
}

export function invitationUrl(invitationId: string, tokenVersion: number): string {
  return `${getHarlyPublicOrigin()}/schedule/${invitationToken(invitationId, tokenVersion)}`;
}

export function parseInvitationToken(token: string): { invitationId: string; signature: string } | null {
  const [invitationId, sent, ...rest] = token.split(".");
  if (!invitationId || !sent || rest.length > 0 || !isUuid(invitationId) || sent.length > 100) return null;
  return { invitationId, signature: sent };
}

export function signatureMatches(sent: string, invitationId: string, tokenVersion: number): boolean {
  const expected = Buffer.from(signature(invitationId, tokenVersion));
  const actual = Buffer.from(sent);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
