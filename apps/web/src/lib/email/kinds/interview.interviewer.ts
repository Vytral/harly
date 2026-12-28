import { createElement } from "react";
import { z } from "zod";

import { resolveEmailLocale } from "@harly/config/email-locale";
import {
  buildIcsAttachment,
  interviewIcsUid,
  InterviewTeamNotice,
  interviewTeamNoticeSubject,
  type InterviewTeamNoticeAction,
} from "@harly/emails";

import { teamEmailMask } from "@/features/comms/team-mask";
import {
  interviewModeTitle,
  interviewTypeTitle,
} from "@/features/interviews/shared";
import { translatorFor } from "@/i18n/translator";
import type { sendWorkspaceEmail } from "@/lib/email";
import { loadTeamMemberEmailLocale } from "@/lib/email/application-email";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";
import {
  formatInterviewWhen,
  resolveInterviewTimeZone,
} from "@/lib/email/interview-time";

import { optional, required } from "./payload";
import { log } from "./shared";
import {
  APPLICATION_CLOSED_NOTE,
  applicationClosed,
  currentInterviewState,
  interviewCandidateId,
} from "./shared-interview";
import { defineOutboxKind } from "./define";

const INCOMPLETE = "Missing interviewer email recipient or context.";
/**
 * Email to a teammate on an interview, with the calendar file: the invitation,
 * a change, a cancellation, the 24 hour reminder, and the overdue-feedback
 * nudge. This is how an interviewer learns of an interview whatever video
 * tool and calendar the workspace uses.
 */
export default defineOutboxKind({
  kind: "interview.interviewer",
  payload: z.looseObject({
    recipientEmail: required(INCOMPLETE),
    recipientName: optional(),
    recipientRole: optional(),
    action: required<InterviewTeamNoticeAction>(INCOMPLETE),
    candidateName: required(INCOMPLETE),
    companyName: required(INCOMPLETE),
    jobTitle: required(INCOMPLETE),
    interviewType: optional(),
    interviewTypeId: optional(),
    modeId: optional(),
    mode: optional(),
    scheduledAt: optional(),
    timeZone: optional<string | null>(),
    location: optional(),
    durationMins: optional<number>(),
    notes: optional(),
    panel: optional<string[]>(),
    candidateUrl: optional(),
    interviewId: required(INCOMPLETE),
    revision: optional<number>(),
  }),
  async check({ row, database, fail, cancel }, payload) {
    const when = payload.scheduledAt ? new Date(payload.scheduledAt) : null;
    if (!when || Number.isNaN(when.getTime())) {
      return { done: await fail("Missing or invalid interview schedule.") };
    }
    const current = await currentInterviewState(
      row.workspaceId,
      payload.interviewId,
      database,
    );
    if (
      payload.action === "scheduled" ||
      payload.action === "rescheduled" ||
      payload.action === "reminder"
    ) {
      if (current && current.status !== "scheduled") {
        return { done: await cancel("The interview is no longer scheduled.") };
      }
      if (payload.action === "reminder" && applicationClosed(current)) {
        return { done: await cancel(APPLICATION_CLOSED_NOTE) };
      }
    }

    return { data: { when } };
  },
  async deliver(
    { row, database, send, markSent, fail, options },
    payload,
    { when },
  ) {
    const timeZone = resolveInterviewTimeZone(payload.timeZone);
    const locale = resolveEmailLocale(
      await loadTeamMemberEmailLocale(payload.recipientEmail, database),
    );
    const whenLabel = formatInterviewWhen(when, timeZone, locale);
    const branding = await getWorkspaceEmailBranding(row.workspaceId);
    const labels = translatorFor(locale, "labels.interviews");
    const interviewType = payload.interviewTypeId
      ? interviewTypeTitle(labels, payload.interviewTypeId)
      : (payload.interviewType ?? interviewTypeTitle(labels, ""));
    const mode = payload.modeId
      ? interviewModeTitle(labels, payload.modeId)
      : payload.mode;
    const duration = payload.durationMins
      ? `${payload.durationMins} min`
      : undefined;
    const mask = await teamEmailMask({
      workspaceId: row.workspaceId,
      locale,
      candidateId: await interviewCandidateId(row.workspaceId, payload.interviewId, database),
      name: payload.candidateName,
      database,
    });
    const candidateName = mask ? mask.hidden : payload.candidateName;
    const notes = mask && payload.notes ? mask.scrub(payload.notes) : payload.notes;
    // A link stays usable; a written place may name the person.
    const location =
      mask && payload.location && !/^https?:\/\//i.test(payload.location)
        ? mask.scrub(payload.location)
        : payload.location;
    const subject = interviewTeamNoticeSubject({
      action: payload.action,
      candidateName,
      jobTitle: payload.jobTitle,
      locale,
    });
    const calendarSequence =
      typeof payload.revision === "number"
        ? Math.floor(payload.revision / 1000)
        : 0;
    const attachments =
      payload.action === "feedback_due"
        ? undefined
        : [
            buildIcsAttachment({
              uid: interviewIcsUid(payload.interviewId),
              method: payload.action === "canceled" ? "CANCEL" : "REQUEST",
              sequence: calendarSequence,
              summary: `${interviewType} — ${candidateName} (${payload.jobTitle})`,
              start: when,
              durationMins: payload.durationMins ?? 60,
              location,
              organizer: {
                email: payload.recipientEmail,
                name: payload.companyName,
              },
              attendee: {
                email: payload.recipientEmail,
                name: payload.recipientName,
              },
            }),
          ];

    let delivered: Awaited<ReturnType<typeof sendWorkspaceEmail>> = false;
    try {
      delivered = await send(
        {
          to: payload.recipientEmail,
          subject,
          attachments,
          react: createElement(InterviewTeamNotice, {
            action: payload.action,
            recipientName: payload.recipientName,
            locale,
            companyName: payload.companyName,
            companyLogoUrl: branding.logoUrl ?? undefined,
            hideBranding: branding.hideBranding,
            accentColor: branding.primaryColor ?? undefined,
            socialLinks: branding.socialLinks,
            candidateName,
            jobTitle: payload.jobTitle,
            interviewType,
            when: whenLabel,
            mode,
            location,
            duration,
            panel: payload.panel,
            notes,
            candidateUrl: payload.candidateUrl,
          }),
          ...options(),
        },
        row.actorId,
      );
    } catch (error) {
      log.error(error, "interviewer email render/send failed");
    }
    if (!delivered) {
      return fail("Email provider did not accept the interviewer email.");
    }
    await markSent(delivered);
    return true;
  },
});
