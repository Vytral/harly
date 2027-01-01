import "server-only";

import { and, eq, isNull } from "drizzle-orm";
import { cookies } from "next/headers";

import { candidates, db, interviewInvitations, jobAlertSubscriptions } from "@harly/db";

import { readCandidateLink } from "@/features/candidate-links/service";
import { readAlertToken } from "@/features/job-alerts/token";
import { candidateInvitationState, loadInvitationContext } from "@/features/scheduling/candidate-state";
import { parseInvitationToken, signatureMatches } from "@/features/scheduling/token";
import { PORTAL_SESSION_COOKIE, resolvePortalSession } from "@/lib/portal-auth";
import { matchesPathPrefix } from "@/lib/proxy-routes";

import { isLocale, type Locale } from "./config";

/**
 * The language a candidate picked. A cookie of its own: whoever also signs in
 * to the dashboard in this browser keeps their language there.
 */
export const CANDIDATE_LOCALE_COOKIE = "harly_candidate_locale";

const CANDIDATE_PATHS = ["/portal", "/api/portal", "/c", "/schedule", "/sign", "/job-alerts"];

export const isCandidatePath = (pathname: string | null): pathname is string =>
  Boolean(pathname) && CANDIDATE_PATHS.some((prefix) => matchesPathPrefix(pathname!, prefix));

/** Whose page this is: the one a personal link names, else whoever is signed in. */
export type LocaleOwner =
  | { kind: "candidate"; workspaceId: string; candidateId: string }
  | { kind: "job_alert"; workspaceId: string; subscriptionId: string };

export async function localeOwner(
  pathname: string,
  /** To write, a personal link must still work; an old one only shows the page. */
  use: "read" | "write" = "read",
): Promise<LocaleOwner | null> {
  const [, root, token] = pathname.split("/");
  if (token && root === "c") {
    const read = await readCandidateLink(token);
    if (use === "write" && read?.state !== "valid") return null;
    const link = read?.link;
    if (link?.candidateId) return { kind: "candidate", workspaceId: link.workspaceId, candidateId: link.candidateId };
  }
  if (token && root === "schedule") {
    const parsed = parseInvitationToken(token);
    const [row] = parsed
      ? await db
          .select({
            workspaceId: interviewInvitations.workspaceId,
            candidateId: interviewInvitations.candidateId,
            version: interviewInvitations.tokenVersion,
          })
          .from(interviewInvitations)
          .where(eq(interviewInvitations.id, parsed.invitationId))
      : [];
    const signed = row && signatureMatches(parsed!.signature, parsed!.invitationId, row.version);
    if (use === "write") {
      const context = signed ? await loadInvitationContext(parsed!.invitationId) : null;
      const state = context && candidateInvitationState(context);
      if (state !== "open" && state !== "booked") return null;
    }
    if (signed) {
      return { kind: "candidate", workspaceId: row.workspaceId, candidateId: row.candidateId };
    }
  }
  if (token && root === "job-alerts") {
    const claim = readAlertToken(token);
    return claim ? { kind: "job_alert", ...claim } : null;
  }
  const raw = (await cookies()).get(PORTAL_SESSION_COOKIE)?.value;
  const session = raw ? await resolvePortalSession(raw) : null;
  return session ? { kind: "candidate", workspaceId: session.workspaceId, candidateId: session.candidateId } : null;
}

/** The language kept for the person whose page this is; null when there is none. */
export async function storedCandidateLocale(pathname: string): Promise<Locale | null> {
  const owner = await localeOwner(pathname);
  if (!owner) return null;
  const [row] =
    owner.kind === "candidate"
      ? await db
          .select({ locale: candidates.preferredEmailLocale })
          .from(candidates)
          .where(and(eq(candidates.id, owner.candidateId), eq(candidates.workspaceId, owner.workspaceId)))
      : await db
          .select({ locale: jobAlertSubscriptions.locale })
          .from(jobAlertSubscriptions)
          .where(
            and(
              eq(jobAlertSubscriptions.id, owner.subscriptionId),
              eq(jobAlertSubscriptions.workspaceId, owner.workspaceId),
            ),
          );
  return row?.locale && isLocale(row.locale) ? row.locale : null;
}

/** Emails to this person follow what they picked. */
export async function rememberCandidateLocale(pathname: string, locale: Locale): Promise<void> {
  const owner = await localeOwner(pathname, "write");
  if (owner?.kind === "candidate") {
    await db
      .update(candidates)
      .set({ preferredEmailLocale: locale, updatedAt: new Date() })
      .where(
        and(
          eq(candidates.id, owner.candidateId),
          eq(candidates.workspaceId, owner.workspaceId),
          isNull(candidates.deletedAt),
          isNull(candidates.anonymizedAt),
        ),
      );
  } else if (owner) {
    await db
      .update(jobAlertSubscriptions)
      .set({ locale })
      .where(
        and(
          eq(jobAlertSubscriptions.id, owner.subscriptionId),
          eq(jobAlertSubscriptions.workspaceId, owner.workspaceId),
        ),
      );
  }
}
