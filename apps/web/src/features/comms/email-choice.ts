import "server-only";

import { ApiError } from "@harly/api";
import type { db } from "@harly/db";

import type { AppliedTransition } from "@/features/applications/transitions";

import { isApplicationStatusHidden } from "./email-rules";
import type { MoveSkipReason } from "./move-report";

/**
 * The candidate email as REST and MCP take and answer it. `notifyCandidate` in a
 * request is `true` (send), `false` (do not send) or `"policy"` (follow the
 * workspace's rule, which is also what saying nothing does).
 */
export type NotifyCandidate = boolean | "policy" | undefined;

export type CandidateEmailAnswer = {
  /**
   * `queued`: the email leaves, at `sendAt` when that is set. `held`: a
   * rejection email waiting for `sendAt`; reopening the application cancels it.
   * `skipped`: no email, see `reason`.
   */
  status: "queued" | "held" | "skipped";
  reason: MoveSkipReason | "unchanged" | null;
  sendAt: string | null;
  /** Set while a queued stage email can still be cancelled. */
  emailId: string | null;
};

export const skippedEmail = (reason: MoveSkipReason | "unchanged"): CandidateEmailAnswer => ({
  status: "skipped",
  reason,
  sendAt: null,
  emailId: null,
});

/** The explicit send or skip; undefined leaves it to the rule. */
export const explicitChoice = (choice: NotifyCandidate): boolean | undefined =>
  choice === "policy" ? undefined : choice;

export const NEVER_EMAILS_MESSAGE =
  "This operation does not email the candidate, so nothing was changed. Repeat the request with `notifyCandidate` false or \"policy\", or without it.";

/** For operations that have no candidate email: asking for one is refused. */
export function refuseEmailThatDoesNotExist(choice: NotifyCandidate): void {
  if (choice !== true) return;
  throw ApiError.unprocessable(NEVER_EMAILS_MESSAGE, { code: "candidate_email_not_applicable" });
}

/** What a committed change did about each application's candidate email. */
export async function candidateEmailAnswers(
  workspaceId: string,
  applied: readonly AppliedTransition[],
  database?: typeof db,
): Promise<CandidateEmailAnswer[]> {
  const statusHidden = applied.some((item) => item.candidateEmail?.send)
    ? await isApplicationStatusHidden(workspaceId, database)
    : false;
  return applied.map((item) => {
    if (!item.changed) return skippedEmail("unchanged");
    const email = item.candidateEmail;
    if (!email) return skippedEmail("not_applicable");
    if (!email.send) return skippedEmail(email.reason);
    const queued = item.effects.emails.find(
      (candidate) => candidate.applicationId === item.application.id,
    );
    if (!queued) return skippedEmail("not_applicable");
    const sendAt = email.sendAt?.toISOString() ?? null;
    if (queued.type === "rejected") {
      return { status: sendAt ? "held" : "queued", reason: null, sendAt, emailId: null };
    }
    if (statusHidden) return skippedEmail("status_hidden");
    return { status: "queued", reason: null, sendAt, emailId: sendAt ? queued.eventId : null };
  });
}

/**
 * The response body of a change to one application. `candidateEmail` is added
 * only when the request said something about it, so older clients get the body
 * they always got.
 */
export async function withCandidateEmail<T extends object>(
  body: T,
  input: { workspaceId: string; choice: NotifyCandidate; applied?: AppliedTransition },
): Promise<T & { candidateEmail?: CandidateEmailAnswer }> {
  if (input.choice === undefined) return body;
  const [answer] = input.applied
    ? await candidateEmailAnswers(input.workspaceId, [input.applied])
    : [skippedEmail("not_applicable")];
  return { ...body, candidateEmail: answer };
}
