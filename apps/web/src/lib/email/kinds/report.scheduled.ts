import { createElement } from "react";
import { z } from "zod";

import { CustomTemplateEmail } from "@harly/emails";

import { optional, required } from "./payload";
import { defineOutboxKind } from "./define";

const INCOMPLETE = "Scheduled report payload is incomplete.";
export default defineOutboxKind({
  kind: "report.scheduled",
  silentFailure: true,
  payload: z.looseObject({
    to: required(INCOMPLETE),
    subject: required(INCOMPLETE),
    bodyHtml: required(INCOMPLETE),
    companyName: optional(),
  }),
  async deliver({ send, markSent, fail, options }, payload) {
    const delivered = await send({
      to: payload.to,
      subject: payload.subject,
      react: createElement(CustomTemplateEmail, {
        bodyHtml: payload.bodyHtml,
        companyName: payload.companyName ?? "Harly",
      }),
      ...options(),
    });
    if (!delivered) {
      return fail("Email was not sent.");
    }
    await markSent(delivered);
    return true;
  },
});
