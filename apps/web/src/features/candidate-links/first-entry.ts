import "server-only";

import { and, eq, isNull } from "drizzle-orm";

import {
  applications,
  candidatePortalCredentials,
  candidatePortalPasskeys,
  candidatePortalSessions,
  candidates,
  db,
} from "@harly/db";

import { isPortalEnabled } from "@/lib/portal-auth";
import { getPortalAuthMethods } from "@/lib/portal-auth-methods";

import { emailBinding, issueCandidateLink } from "./service";

export const FIRST_ENTRY_TTL_MS = 7 * 86_400_000;

type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * What a link in an email proves is control of the address, so it signs in only
 * where the workspace already lets an emailed secret do that: a magic link, or a
 * password, which an emailed reset sets. Access codes and single sign-on alone
 * do not.
 */
export async function emailEntryAllowed(workspaceId: string): Promise<boolean> {
  if (!(await isPortalEnabled(workspaceId))) return false;
  const methods = await getPortalAuthMethods(workspaceId);
  return methods.password || methods.magicLink;
}

/** No password and no passkey of their own. */
export async function isCredentialless(candidateId: string, executor: Executor = db): Promise<boolean> {
  const [password] = await executor
    .select({ id: candidatePortalCredentials.candidateId })
    .from(candidatePortalCredentials)
    .where(eq(candidatePortalCredentials.candidateId, candidateId))
    .limit(1);
  if (password) return false;
  const [passkey] = await executor
    .select({ id: candidatePortalPasskeys.id })
    .from(candidatePortalPasskeys)
    .where(eq(candidatePortalPasskeys.candidateId, candidateId))
    .limit(1);
  return !passkey;
}

/** The live candidate, only while `matches` their current address. */
export async function candidateAt(
  workspaceId: string,
  candidateId: string,
  matches: { email: string } | { emailHash: string | undefined },
  executor: Executor = db,
) {
  const query = executor
    .select({ id: candidates.id, email: candidates.email, firstName: candidates.firstName })
    .from(candidates)
    .where(
      and(
        eq(candidates.id, candidateId),
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .limit(1);
  // In a transaction the address must not change until the link is spent.
  const [row] = executor === db ? await query : await query.for("share");
  if (!row) return null;
  const hash = emailBinding(row.email);
  const wanted = "email" in matches ? emailBinding(matches.email) : matches.emailHash;
  return hash === wanted ? row : null;
}

/**
 * A sign-in address for someone who has no way into the portal yet, or null when
 * the email should keep the ordinary one. `renewal` skips the "never signed in"
 * condition: the person asked for a link to replace one of theirs.
 * Nothing here reads application status, so a held rejection changes nothing.
 */
export async function firstEntryUrl(input: {
  workspaceId: string;
  applicationId: string | null;
  candidateId?: string | null;
  email: string;
  renewal?: boolean;
}): Promise<string | null> {
  const { workspaceId, applicationId, email } = input;
  let candidateId = input.candidateId ?? null;
  if (!candidateId && applicationId) {
    const [application] = await db
      .select({ candidateId: applications.candidateId })
      .from(applications)
      .where(and(eq(applications.id, applicationId), eq(applications.workspaceId, workspaceId)))
      .limit(1);
    candidateId = application?.candidateId ?? null;
  }
  if (!candidateId) return null;
  if (!(await candidateAt(workspaceId, candidateId, { email }))) return null;
  if (!(await emailEntryAllowed(workspaceId))) return null;
  if (!(await isCredentialless(candidateId))) return null;
  if (!input.renewal) {
    const [session] = await db
      .select({ id: candidatePortalSessions.id })
      .from(candidatePortalSessions)
      .where(eq(candidatePortalSessions.candidateId, candidateId))
      .limit(1);
    if (session) return null;
  }
  const link = await issueCandidateLink(db, {
    workspaceId,
    purpose: "first_entry",
    candidateId,
    applicationId,
    data: { emailHash: emailBinding(email) },
    ttlMs: FIRST_ENTRY_TTL_MS,
  });
  return link.url;
}
