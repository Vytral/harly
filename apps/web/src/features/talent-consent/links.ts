import "server-only";

import { and, eq, isNull } from "drizzle-orm";

import { candidates, db } from "@harly/db";

import { emailBinding, issueCandidateLink } from "@/features/candidate-links/service";

export const CONSENT_LINK_PURPOSE = "talent_consent";
/** How long after the consent lapsed its renewal link still works. */
const GRACE_MS = 14 * 86_400_000;

export type ConsentLinkAction = "renew" | "withdraw";

/** The person a link was sent to, while the address is still theirs. */
export async function consentPerson(
  workspaceId: string,
  candidateId: string | null,
  emailHash: string | undefined,
  executor: Pick<typeof db, "select"> = db,
) {
  if (!candidateId) return null;
  const [row] = await executor
    .select({ email: candidates.email })
    .from(candidates)
    .where(
      and(
        eq(candidates.id, candidateId),
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
        isNull(candidates.anonymizedAt),
      ),
    )
    .limit(1);
  return row && emailBinding(row.email) === emailHash ? row : null;
}

/** A link for one of the two actions, created where the email leaves. */
export async function consentLink(input: {
  workspaceId: string;
  candidateId: string;
  email: string;
  action: ConsentLinkAction;
  expiresAt: Date;
}): Promise<string> {
  const until = input.expiresAt.getTime() + (input.action === "renew" ? GRACE_MS : 0);
  const { url } = await issueCandidateLink(db, {
    workspaceId: input.workspaceId,
    purpose: CONSENT_LINK_PURPOSE,
    candidateId: input.candidateId,
    data: { action: input.action, emailHash: emailBinding(input.email) },
    ttlMs: Math.max(until - Date.now(), 60_000),
  });
  return url;
}
