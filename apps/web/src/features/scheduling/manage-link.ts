import "server-only";

import { and, eq } from "drizzle-orm";

import { db, interviewInvitations } from "@harly/db";

import { createLogger } from "@/lib/logger";

import { candidateInvitationState, loadInvitationContext } from "./candidate-state";
import { invitationUrl } from "./token";

const log = createLogger("interview-manage-link");

/**
 * The page where the candidate changes or cancels a self-booked interview, for
 * an email about it. Signed at delivery and never stored. Judged by the
 * candidate's rule, so a held rejection changes nothing. Null when the
 * interview was not self-booked or the link no longer does anything.
 */
export async function manageLink(input: {
  workspaceId: string;
  interviewId: string;
  /** Only when a cancelled interview can be booked again. */
  rebookOnly?: boolean;
}): Promise<string | null> {
  try {
    const [row] = await db
      .select({ id: interviewInvitations.id, tokenVersion: interviewInvitations.tokenVersion })
      .from(interviewInvitations)
      .where(
        and(
          eq(interviewInvitations.workspaceId, input.workspaceId),
          eq(interviewInvitations.interviewId, input.interviewId),
        ),
      )
      .limit(1);
    if (!row) return null;
    const context = await loadInvitationContext(row.id);
    const state = context ? candidateInvitationState(context) : "closed";
    const useful = input.rebookOnly ? state === "open" : state === "booked";
    return useful ? invitationUrl(row.id, row.tokenVersion) : null;
  } catch (error) {
    // The email matters more than the link in it.
    log.error({ error, interviewId: input.interviewId }, "could not build the link to change an interview");
    return null;
  }
}
