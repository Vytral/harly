import "server-only";

import { createHash } from "node:crypto";

import { enforceRateLimit } from "@/server/api/ratelimit";

/**
 * Throttles for the anonymous apply flow that are independent of the client IP.
 *
 * - Per recipient: a confirmation email goes to whatever address the applicant
 *   types, so one address may only trigger a few submissions per hour (the key
 *   is a hash, never the raw address).
 * - Per job: caps a flood against a single posting.
 *
 * Throws `ApiError.rateLimited` when a limit is exhausted.
 */
export const APPLY_EMAIL_LIMIT = 3;
export const APPLY_EMAIL_WINDOW_MS = 60 * 60 * 1000;
export const APPLY_JOB_LIMIT = 300;
export const APPLY_JOB_WINDOW_MS = 60 * 60 * 1000;

export function hashApplicantEmail(email: string): string {
  return createHash("sha256")
    .update(email.trim().toLowerCase())
    .digest("hex")
    .slice(0, 32);
}

export async function enforceApplyThrottles(
  workspaceId: string,
  jobSlug: string,
  email: string,
): Promise<void> {
  await enforceRateLimit(
    `public:apply:email:${workspaceId}:${hashApplicantEmail(email)}`,
    { limit: APPLY_EMAIL_LIMIT, windowMs: APPLY_EMAIL_WINDOW_MS },
  );
  await enforceRateLimit(`public:apply:job:${workspaceId}:${jobSlug}`, {
    limit: APPLY_JOB_LIMIT,
    windowMs: APPLY_JOB_WINDOW_MS,
  });
}
