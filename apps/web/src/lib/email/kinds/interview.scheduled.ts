import { createElement } from "react";

import {
  CustomTemplateEmail,
  InterviewScheduled,
  interviewScheduledSubject,
  meetingUrl,
} from "@harly/emails";
import { renderActiveEmailTemplate } from "@/features/email-templates/data";
import { interviewModeTitle } from "@/features/interviews/shared";

import { defineInterviewKind } from "./shared-interview";

export default defineInterviewKind({
  kind: "interview.scheduled",
  summaryDetails: ({
    payload,
    interviewTypeLabel,
    interviewModeLabel,
    recipientLabels,
  }) =>
    [
      interviewTypeLabel,
      interviewModeLabel ?? interviewModeTitle(recipientLabels, "video"),
      payload.location,
    ]
      .filter(Boolean)
      .join(" · "),
  async compose({
    row,
    send,
    candidateOptions,
    payload,
    branding,
    common,
    when,
    whenLabel,
    dateLabel,
    timeLabel,
    duration,
    firstName,
    lastName,
    recipientLocale,
    recipientLabels,
    interviewTypeLabel,
    interviewModeLabel,
    calendarAttachments,
    manageUrl,
  }) {
    const custom = await renderActiveEmailTemplate(
      row.workspaceId,
      "interview_invite",
      {
        candidate_first_name: firstName ?? "",
        candidate_last_name: lastName.join(" "),
        candidate_full_name: payload.candidateName ?? "",
        company_name: payload.companyName,
        job_title: payload.jobTitle,
        interview_date: dateLabel,
        interview_time: timeLabel,
        interview_location: payload.location,
        meeting_link: meetingUrl(payload.location) ?? undefined,
        interview_duration: duration,
        interviewer_name: payload.interviewerName,
      },
      recipientLocale,
    );
    const interviewSubject = custom
      ? custom.subject
      : interviewScheduledSubject({
          companyName: payload.companyName,
          jobTitle: payload.jobTitle,
          locale: recipientLocale,
        });
    const delivered = await send(
      custom
        ? {
            to: payload.candidateEmail,
            subject: interviewSubject,
            react: createElement(CustomTemplateEmail, {
              bodyHtml: custom.bodyHtml,
              locale: recipientLocale,
              interview: {
                when: whenLabel,
                location: payload.location,
                candidateMessage: payload.candidateMessage,
                manageUrl,
              },
              companyName: payload.companyName,
              companyLogoUrl: branding.logoUrl ?? undefined,
              hideBranding: branding.hideBranding,
              accentColor: branding.primaryColor ?? undefined,
              socialLinks: branding.socialLinks,
            }),
            attachments: calendarAttachments("REQUEST"),
            ...(await candidateOptions({
              email: payload.candidateEmail,
              replyTo: payload.replyTo,
            })),
          }
        : {
            to: payload.candidateEmail,
            subject: interviewSubject,
            attachments: calendarAttachments("REQUEST"),
            react: createElement(InterviewScheduled, {
              ...common,
              interviewType: interviewTypeLabel,
              when: whenLabel,
              mode:
                interviewModeLabel ??
                interviewModeTitle(recipientLabels, "video"),
              location: payload.location,
              duration,
              startIso: when.toISOString(),
              durationMins: payload.durationMins,
              candidateMessage: payload.candidateMessage,
              locale: recipientLocale,
              manageUrl,
            }),
            ...(await candidateOptions({
              email: payload.candidateEmail,
              replyTo: payload.replyTo,
            })),
          },
      row.actorId,
    );
    return { subject: interviewSubject, delivered };
  },
});
