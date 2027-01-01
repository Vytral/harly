import { createElement } from "react";

import { InterviewCanceled, interviewCanceledSubject } from "@harly/emails";

import { defineInterviewKind } from "./shared-interview";

export default defineInterviewKind({
  kind: "interview.canceled",
  async compose({
    row,
    send,
    candidateOptions,
    payload,
    common,
    whenLabel,
    recipientLocale,
    interviewTypeLabel,
    calendarAttachments,
    current,
    manageUrl,
  }) {
    const interviewSubject = interviewCanceledSubject({
      companyName: payload.companyName,
      jobTitle: payload.jobTitle,
      locale: recipientLocale,
    });
    const delivered = await send(
      {
        to: payload.candidateEmail,
        subject: interviewSubject,
        attachments: calendarAttachments("CANCEL"),
        react: createElement(InterviewCanceled, {
          ...common,
          interviewType: interviewTypeLabel,
          when: whenLabel,
          // With a link to book again, "reply and we will find a time" would contradict it.
          offerNewTime: !manageUrl && (!current || current.applicationStatus === "active"),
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
