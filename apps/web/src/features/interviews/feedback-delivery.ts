import "server-only";

import { and, eq, sql } from "drizzle-orm";

import { db, interviewFeedbackRequests, organization } from "@harly/db";

import { decide, type DecideInput } from "@/features/comms/decide";
import { enqueueTeamEmail } from "@/features/comms/enqueue-team-email";
import { notify } from "@/features/comms/notify";
import { getTranslations } from "@/i18n/server";
import { processEmailOutbox } from "@/lib/email/outbox-processor";
import { getHarlyPublicOrigin } from "@/lib/public-origin";

import { remindableSql, type OverdueFeedbackRequest } from "./feedback-requests";
import { interviewTypeTitle } from "./shared";

/**
 * One reminder for one feedback request, sent by the cron or by a teammate. The
 * claim is a single conditional update, so whoever comes second (another person,
 * another run) sends nothing for a day.
 */

/** A teammate who pressed "Remind now"; the cron passes none. */
export type ReminderSender = { userId: string; name: string };

export type ReminderOutcome =
  | { sent: true; reminderCount: number; remindedAt: Date }
  | { sent: false; reason: "notDue" | "unreachable" };

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function reminderInput(request: OverdueFeedbackRequest, sender?: ReminderSender): DecideInput {
  return {
    workspaceId: request.workspaceId,
    actorUserId: sender?.userId ?? null,
    surface: sender ? "dashboard" : "system",
    event: {
      kind: "team",
      type: "feedback.due",
      applicationId: request.applicationId,
      recipients: [request.userId],
      panel: request.interviewId ? [request.userId] : undefined,
    },
  };
}

export async function sendFeedbackReminder(
  request: OverdueFeedbackRequest,
  { now = new Date(), sender }: { now?: Date; sender?: ReminderSender } = {},
): Promise<ReminderOutcome> {
  const input = reminderInput(request, sender);

  const result = await db.transaction(async (tx) => {
    // A person is told why nothing was sent, and the reminder is not used up.
    if (sender && (await decide(input, tx)).team.length === 0) {
      return { sent: false as const, reason: "unreachable" as const };
    }
    const [claimed] = await tx
      .update(interviewFeedbackRequests)
      .set({
        remindedAt: now,
        reminderCount: sql`${interviewFeedbackRequests.reminderCount} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(interviewFeedbackRequests.id, request.id),
          eq(interviewFeedbackRequests.workspaceId, request.workspaceId),
          remindableSql(now),
        ),
      )
      .returning({ reminderCount: interviewFeedbackRequests.reminderCount });
    if (!claimed) return { sent: false as const, reason: "notDue" as const };

    const values = { candidateName: request.candidateName, job: request.jobTitle };
    await notify(
      {
        ...input,
        notificationType: request.interviewId ? "interview.feedback_due" : "feedback.reminder",
        href: `/dashboard/candidates/${request.candidateId}?application=${request.applicationId}`,
        metadata: { interviewId: request.interviewId, applicationId: request.applicationId },
        copy: sender
          ? { key: "feedbackReminder", values: { ...values, actor: sender.name } }
          : { key: request.interviewId ? "interviewFeedbackDue" : "feedbackRequestDue", values },
        dedupeKey: `interview-feedback:${request.id}:${claimed.reminderCount}`,
      },
      tx,
    );
    const outboxId = await queueInterviewEmail(tx, request, claimed.reminderCount);
    return { sent: true as const, reminderCount: claimed.reminderCount, outboxId };
  });

  if (!result.sent) return result;
  if (result.outboxId) {
    await processEmailOutbox({ ids: [result.outboxId], workspaceId: request.workspaceId });
  }
  return { sent: true, reminderCount: result.reminderCount, remindedAt: now };
}

/**
 * The reminder email is written around an interview; feedback asked for from a
 * profile is reminded through the inbox and the reviewer's chosen digests.
 */
async function queueInterviewEmail(
  tx: Tx,
  request: OverdueFeedbackRequest,
  reminderCount: number,
): Promise<string | null> {
  const { interviewId, userEmail, interviewType, scheduledAt } = request;
  if (!interviewId || !userEmail || !interviewType || !scheduledAt) return null;
  const { team } = await decide(reminderInput(request), tx);
  const mode = team[0]?.email.mode ?? "off";
  if (mode === "off") return null;
  const [company] = await tx
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, request.workspaceId))
    .limit(1);
  const tl = await getTranslations("labels.interviews");
  return enqueueTeamEmail({
    workspaceId: request.workspaceId,
    userId: request.userId,
    mode,
    kind: "interview.interviewer",
    about: {
      type: "interview.feedback_due",
      applicationId: request.applicationId,
      candidateId: request.candidateId,
    },
    payload: {
      recipientEmail: userEmail,
      recipientName: request.userName ?? undefined,
      action: "feedback_due",
      candidateName: request.candidateName,
      companyName: company?.name ?? "",
      jobTitle: request.jobTitle,
      interviewType: interviewTypeTitle(tl, interviewType),
      interviewTypeId: interviewType,
      scheduledAt: scheduledAt.toISOString(),
      interviewId,
      candidateUrl: `${getHarlyPublicOrigin()}/dashboard/candidates/${request.candidateId}?application=${request.applicationId}`,
    },
    dedupeKey: `interview:${interviewId}:feedback-due:${request.userId}:${reminderCount}`,
    database: tx,
  });
}

/** The cron's nudge of one overdue request; false when somebody was first. */
export async function nudgeOverdueFeedback(
  request: OverdueFeedbackRequest,
  now: Date = new Date(),
): Promise<boolean> {
  return (await sendFeedbackReminder(request, { now })).sent;
}
