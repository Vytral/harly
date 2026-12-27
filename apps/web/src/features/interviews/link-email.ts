import "server-only";

import { and, eq, isNull, sql } from "drizzle-orm";

import { isDemoMode } from "@harly/config";
import { candidates, db, emailOutbox, interviews, jobs, organization } from "@harly/db";

import { getTranslations } from "@/i18n/server";
import { enqueueEmailOutbox } from "@/lib/email/outbox-processor";
import { resolveCandidateReplyTo } from "@/lib/email/reply-to";

import { resolveInterviewZone } from "./email-queue";
import { interviewModeTitle, interviewTypeTitle } from "./shared";

/**
 * "Here is the link": an upcoming video interview whose link the candidate does
 * not have, or has in an older form. Delivery drops it if the interview, its
 * link or the application changed meanwhile, by the same rule for a held
 * rejection as for an active application.
 */
export async function queueLinkEmail(input: {
  workspaceId: string;
  interviewId: string;
  /** One per interview and link: what makes it go out once. */
  dedupeKey: string;
  database?: typeof db;
}): Promise<boolean> {
  if (isDemoMode()) return false;
  const database = input.database ?? db;
  const [row] = await database
    .select({
      interview: interviews,
      candidateEmail: candidates.email,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      companyName: organization.name,
      jobTitle: jobs.title,
    })
    .from(interviews)
    .innerJoin(candidates, and(eq(candidates.id, interviews.candidateId), isNull(candidates.deletedAt)))
    .innerJoin(jobs, and(eq(jobs.id, interviews.jobId), isNull(jobs.deletedAt)))
    .innerJoin(organization, eq(organization.id, interviews.workspaceId))
    .where(and(eq(interviews.workspaceId, input.workspaceId), eq(interviews.id, input.interviewId)));
  const interview = row?.interview;
  if (!interview?.meetLink || interview.status !== "scheduled" || interview.scheduledAt <= new Date()) {
    return false;
  }
  const tl = await getTranslations("labels.interviews");
  await enqueueEmailOutbox(
    input.workspaceId,
    "interview.link.ready",
    {
      interviewId: interview.id,
      revision: interview.updatedAt.getTime(),
      candidateEmail: row!.candidateEmail,
      candidateName: `${row!.firstName} ${row!.lastName}`.trim(),
      companyName: row!.companyName,
      jobTitle: row!.jobTitle,
      interviewType: interviewTypeTitle(tl, interview.type),
      interviewTypeId: interview.type,
      modeId: interview.mode,
      mode: interviewModeTitle(tl, interview.mode),
      scheduledAt: interview.scheduledAt.toISOString(),
      timeZone: await resolveInterviewZone({
        workspaceId: input.workspaceId,
        kind: "interview.rescheduled",
        interviewId: interview.id,
        database,
      }),
      location: interview.meetLink,
      durationMins: interview.durationMins,
      candidateMessage: interview.candidateMessage ?? undefined,
      replyTo: await resolveCandidateReplyTo({
        workspaceId: input.workspaceId,
        applicationId: interview.applicationId,
      }),
    },
    input.dedupeKey,
    undefined,
    database,
  );
  return true;
}

/**
 * A retry replaced the video meeting: whoever was sent the old link gets the new
 * one. Somebody who never had it (the team chose not to email) is left alone.
 */
export async function queueReplacedLinkEmail(input: {
  workspaceId: string;
  interviewId: string;
  oldLink: string;
  database?: typeof db;
}): Promise<boolean> {
  const database = input.database ?? db;
  const [current] = await database
    .select({ meetLink: interviews.meetLink })
    .from(interviews)
    .where(and(eq(interviews.workspaceId, input.workspaceId), eq(interviews.id, input.interviewId)));
  if (!current?.meetLink || current.meetLink === input.oldLink) return false;
  const [told] = await database
    .select({ id: emailOutbox.id })
    .from(emailOutbox)
    .where(
      sql`${emailOutbox.workspaceId} = ${input.workspaceId}
        and ${emailOutbox.kind} in ('interview.scheduled', 'interview.rescheduled', 'interview.reminder', 'interview.link.ready')
        and ${emailOutbox.status} <> 'cancelled'
        and ${emailOutbox.payload}->>'interviewId' = ${input.interviewId}
        and ${emailOutbox.payload}->>'location' = ${input.oldLink}`,
    )
    .limit(1);
  if (!told) return false;
  return queueLinkEmail({
    workspaceId: input.workspaceId,
    interviewId: input.interviewId,
    dedupeKey: `interview:${input.interviewId}:link-changed:${current.meetLink}`,
    database,
  });
}
