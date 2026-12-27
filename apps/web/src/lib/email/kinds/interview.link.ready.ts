import { createElement } from "react";

import { InterviewReminder, interviewReminderSubject } from "@harly/emails";
import { interviewModeTitle } from "@/features/interviews/shared";

import { defineInterviewKind } from "./shared-interview";

/** The video link a provider made, or replaced, after the candidate was last told. */
export default defineInterviewKind({
  kind: "interview.link.ready",
  summaryDetails: ({ payload }) => payload.location ?? "",
  async compose({
    row,
    send,
    candidateOptions,
    payload,
    common,
    whenLabel,
    duration,
    recipientLocale,
    recipientLabels,
    interviewTypeLabel,
    interviewModeLabel,
    calendarAttachments,
    manageUrl,
  }) {
    const interviewSubject = interviewReminderSubject({
      companyName: payload.companyName,
      jobTitle: payload.jobTitle,
      locale: recipientLocale,
      linkReady: true,
    });
    const delivered = await send(
      {
        to: payload.candidateEmail,
        subject: interviewSubject,
        // Updates the calendar entry the confirmation made.
        attachments: calendarAttachments("REQUEST"),
        react: createElement(InterviewReminder, {
          ...common,
          linkReady: true,
          interviewType: interviewTypeLabel,
          when: whenLabel,
          mode: interviewModeLabel ?? interviewModeTitle(recipientLabels, "video"),
          location: payload.location,
          duration,
          candidateMessage: payload.candidateMessage,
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
