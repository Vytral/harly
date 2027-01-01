import { createElement } from "react";

import {
  InterviewRescheduled,
  interviewRescheduledSubject,
} from "@harly/emails";
import { interviewModeTitle } from "@/features/interviews/shared";

import { defineInterviewKind } from "./shared-interview";

export default defineInterviewKind({
  kind: "interview.rescheduled",
  async compose({
    row,
    send,
    candidateOptions,
    payload,
    common,
    when,
    whenLabel,
    duration,
    recipientLocale,
    recipientLabels,
    interviewTypeLabel,
    interviewModeLabel,
    calendarAttachments,
    manageUrl,
  }) {
    const interviewSubject = interviewRescheduledSubject({
      companyName: payload.companyName,
      jobTitle: payload.jobTitle,
      locale: recipientLocale,
    });
    const delivered = await send(
      {
        to: payload.candidateEmail,
        subject: interviewSubject,
        attachments: calendarAttachments("REQUEST"),
        react: createElement(InterviewRescheduled, {
          ...common,
          interviewType: interviewTypeLabel,
          when: whenLabel,
          mode:
            interviewModeLabel ?? interviewModeTitle(recipientLabels, "video"),
          location: payload.location,
          duration,
          startIso: when.toISOString(),
          durationMins: payload.durationMins,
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
