import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { deriveSubkey } from "@/lib/derive-subkey";

/**
 * The short-lived link behind `GET .../files/{fileId}/content`. It names the key
 * that asked, so the download re-checks that key when the link is used.
 */
export const DOWNLOAD_LINK_TTL_MS = 60_000;

const payloadSchema = z.object({
  keyId: z.uuid(),
  workspaceId: z.string(),
  candidateId: z.uuid(),
  fileId: z.uuid(),
  expiresAt: z.number(),
});

export type FileDownloadGrant = z.infer<typeof payloadSchema>;

function sign(payload: string): string {
  const master = process.env.AI_ENCRYPTION_KEY || process.env.BETTER_AUTH_SECRET;
  if (!master) {
    throw new Error("AI_ENCRYPTION_KEY or BETTER_AUTH_SECRET is required.");
  }
  return createHmac("sha256", deriveSubkey(master, "api-file-download"))
    .update(payload)
    .digest("base64url");
}

export function createFileDownloadToken(
  grant: Omit<FileDownloadGrant, "expiresAt">,
  now = Date.now(),
): string {
  const payload = Buffer.from(
    JSON.stringify({ ...grant, expiresAt: now + DOWNLOAD_LINK_TTL_MS }),
  ).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

/** Null for anything not signed here or past its expiry. */
export function readFileDownloadToken(
  token: string,
  now = Date.now(),
): FileDownloadGrant | null {
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return null;
  const expected = Buffer.from(sign(payload));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return null;
  }
  const grant = payloadSchema.parse(
    JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
  );
  return grant.expiresAt > now ? grant : null;
}
