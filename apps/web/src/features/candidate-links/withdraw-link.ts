import "server-only";

import { and, eq } from "drizzle-orm";

import { applications, db } from "@harly/db";

import { candidateAt } from "./first-entry";
import { emailBinding, issueCandidateLink } from "./service";

export const WITHDRAW_LINK_TTL_MS = 60 * 86_400_000;

/**
 * The address a confirmation email offers to withdraw with, or null where the
 * workspace has not turned withdrawal on. With or without the portal. Nothing
 * here reads application status, so a held rejection changes nothing.
 */
export async function withdrawLinkUrl(input: {
  workspaceId: string;
  applicationId: string | null;
  email: string;
}): Promise<string | null> {
  const { workspaceId, applicationId, email } = input;
  if (!applicationId) return null;
  // Loaded here: the email registry imports this file, and withdrawal brings the
  // whole transition machinery with it.
  const { candidateWithdrawalEnabled } = await import("@/features/portal/withdraw");
  if (!(await candidateWithdrawalEnabled(workspaceId))) return null;
  const [application] = await db
    .select({ candidateId: applications.candidateId })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.workspaceId, workspaceId)))
    .limit(1);
  if (!application || !(await candidateAt(workspaceId, application.candidateId, { email }))) return null;
  const link = await issueCandidateLink(db, {
    workspaceId,
    purpose: "withdraw",
    candidateId: application.candidateId,
    applicationId,
    data: { emailHash: emailBinding(email) },
    ttlMs: WITHDRAW_LINK_TTL_MS,
  });
  return link.url;
}
