import "server-only";

import { and, eq } from "drizzle-orm";

import { db, interviewFeedbackRequests, user } from "@harly/db";

import { sendFeedbackReminder } from "@/features/interviews/feedback-delivery";
import { selectFeedbackReminderTargets } from "@/features/interviews/feedback-requests";
import type { WorkspaceSearchActor } from "@/features/search/scope";

import { findOpenRequest, mayRemind, remindState } from "./data";
import { feedbackViews, type RemindResult } from "./shared";

/**
 * "Remind now": for whoever asked, or for someone who manages interviews, once
 * a day per request whoever presses, within the same maximum as the cron.
 */
export async function remindFeedbackNow(
  actor: WorkspaceSearchActor,
  requestId: string,
  now: Date = new Date(),
): Promise<RemindResult> {
  if (feedbackViews(actor.permissions).length === 0) return { ok: false, reason: "notAllowed" };
  const request = await findOpenRequest(actor, requestId);
  // Another person's request is the same to them as one that does not exist.
  if (!request || !mayRemind(actor, request)) return { ok: false, reason: "notFound" };
  const state = remindState(request, now);
  if (state !== "ready") return { ok: false, reason: state };

  const [[target], [sender]] = await Promise.all([
    selectFeedbackReminderTargets().where(
      and(
        eq(interviewFeedbackRequests.id, requestId),
        eq(interviewFeedbackRequests.workspaceId, actor.workspaceId),
      ),
    ),
    db.select({ name: user.name }).from(user).where(eq(user.id, actor.userId)).limit(1),
  ]);
  if (!target || !sender) return { ok: false, reason: "notFound" };

  const outcome = await sendFeedbackReminder(target, {
    now,
    sender: { userId: actor.userId, name: sender.name },
  });
  if (outcome.sent) {
    return {
      ok: true,
      reminderCount: outcome.reminderCount,
      remindedAt: outcome.remindedAt.toISOString(),
    };
  }
  if (outcome.reason === "unreachable") return { ok: false, reason: "unreachable" };
  // Someone else was first, or it was answered or closed meanwhile.
  const after = await findOpenRequest(actor, requestId);
  const reason = after ? remindState(after, now) : "ready";
  return { ok: false, reason: reason === "ready" ? "notFound" : reason };
}
