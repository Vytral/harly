import { createElement } from "react";

import { InterviewReminder, interviewReminderSubject } from "@harly/emails";
import { interviewModeTitle } from "@/features/interviews/shared";

import { defineInterviewKind } from "./shared-interview";

export default defineInterviewKind({
  kind: "interview.reminder",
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
    manageUrl,
  }) {
    const interviewSubject = interviewReminderSubject({
      companyName: payload.companyName,
      jobTitle: payload.jobTitle,
      locale: recipientLocale,
    });
    const delivered = await send(
      {
        to: payload.candidateEmail,
        subject: interviewSubject,
        react: createElement(InterviewReminder, {
          ...common,
          interviewType: interviewTypeLabel,
          when: whenLabel,
          mode:
            interviewModeLabel ?? interviewModeTitle(recipientLabels, "video"),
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
