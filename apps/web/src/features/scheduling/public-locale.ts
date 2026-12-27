import "server-only";

import { eq } from "drizzle-orm";

import { candidates, db, interviewInvitations } from "@harly/db";

import { isLocale, type Locale } from "@/i18n/config";

import { parseInvitationToken, signatureMatches } from "./token";

/**
 * The language stored for the candidate of a booking link, so the page opens in
 * it without a session. Null for any other path, an unsigned link or no
 * preference.
 */
export async function scheduleLocaleForPath(pathname: string | null): Promise<Locale | null> {
  const token = /^\/schedule\/([^/]+)\/?$/.exec(pathname ?? "")?.[1];
  const parsed = token ? parseInvitationToken(token) : null;
  if (!parsed) return null;
  const [row] = await db
    .select({ version: interviewInvitations.tokenVersion, locale: candidates.preferredEmailLocale })
    .from(interviewInvitations)
    .innerJoin(candidates, eq(candidates.id, interviewInvitations.candidateId))
    .where(eq(interviewInvitations.id, parsed.invitationId));
  if (!row || !signatureMatches(parsed.signature, parsed.invitationId, row.version)) return null;
  return row.locale && isLocale(row.locale) ? row.locale : null;
}
