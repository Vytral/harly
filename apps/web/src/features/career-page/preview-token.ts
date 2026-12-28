import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { deriveSubkey } from "@/lib/derive-subkey";

export const CAREER_PREVIEW_TTL_MS = 24 * 60 * 60 * 1000;

export type CareerPreviewClaim = { workspaceId: string; draftId: string };

function sign(payload: string): string {
  const master = process.env.AI_ENCRYPTION_KEY || process.env.BETTER_AUTH_SECRET;
  if (!master) throw new Error("AI_ENCRYPTION_KEY or BETTER_AUTH_SECRET is required for preview links.");
  return createHmac("sha256", deriveSubkey(master, "career-preview")).update(payload).digest("base64url");
}

/** The address of a preview is its only credential, so it is signed and expires. */
export function createCareerPreviewToken(claim: CareerPreviewClaim, now = Date.now()): string {
  const payload = Buffer.from(
    JSON.stringify([claim.workspaceId, claim.draftId, now + CAREER_PREVIEW_TTL_MS]),
  ).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function readCareerPreviewToken(token: string, now = Date.now()): CareerPreviewClaim | null {
  const [payload, signature, ...rest] = token.split(".");
  if (!payload || !signature || rest.length) return null;
  const actual = Buffer.from(signature);
  const expected = Buffer.from(sign(payload));
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  // Signed by us, so the shape is ours.
  const [workspaceId, draftId, expiresAt] = JSON.parse(
    Buffer.from(payload, "base64url").toString("utf8"),
  ) as [string, string, number];
  return expiresAt > now ? { workspaceId, draftId } : null;
}
