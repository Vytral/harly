import { createElement } from "react";
import { z } from "zod";

import { decryptSecret } from "@/lib/crypto";

import { optional, required } from "./payload";
import { type EncryptedValue } from "./shared-signature";
import { defineOutboxKind } from "./define";

const INCOMPLETE = "Invalid native signature OTP payload.";
export default defineOutboxKind({
  kind: "native.signature.otp",
  silentFailure: true,
  payload: z.looseObject({
    code: required<EncryptedValue>(INCOMPLETE),
    recipientEmail: required(INCOMPLETE),
    recipientName: optional(),
  }),
  async deliver({ send, markSent, fail, options }, payload) {
    const code = decryptSecret(payload.code);
    const delivered = await send({
      to: payload.recipientEmail,
      subject: "Your Harly Signature verification code",
      react: createElement(
        "div",
        null,
        createElement("p", null, `Hello ${payload.recipientName ?? "there"},`),
        createElement("p", null, "Use this one-time code to continue signing:"),
        createElement(
          "p",
          {
            style: {
              fontSize: "24px",
              fontWeight: 700,
              letterSpacing: "0.2em",
            },
          },
          code,
        ),
        createElement(
          "p",
          null,
          "This code expires in 10 minutes and can only be used once.",
        ),
      ),
      ...options(),
    });
    if (!delivered)
      return fail("Email provider did not accept the native signature OTP.");
    await markSent(delivered);
    return true;
  },
});
