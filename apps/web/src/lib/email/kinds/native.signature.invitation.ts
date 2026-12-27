import { createElement } from "react";
import { z } from "zod";

import { SignatureInvitation, signatureInvitationSubject } from "@harly/emails";

import { decryptSecret } from "@/lib/crypto";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";
import { formatNoticeDate } from "@/lib/esign/native/notice-content";

import { optional, required } from "./payload";
import { appBaseUrl } from "./shared";
import { nativeBrandingProps, type EncryptedValue } from "./shared-signature";
import { defineOutboxKind } from "./define";

const INCOMPLETE = "Invalid native signature invitation payload.";
export default defineOutboxKind({
  kind: "native.signature.invitation",
  payload: z.looseObject({
    token: required<EncryptedValue>(INCOMPLETE),
    recipientEmail: required(INCOMPLETE),
    recipientName: optional(),
    documentName: required(INCOMPLETE),
    subject: optional(),
    message: optional(),
    expiresAt: optional(),
    senderName: optional(),
    signerOrder: optional<number>(),
    signerCount: optional<number>(),
    reminder: optional<boolean>(),
  }),
  async deliver({ row, send, markSent, fail, options }, payload) {
    const token = decryptSecret(payload.token);
    const link = `${appBaseUrl()}/sign/${token}`;
    const branding = await getWorkspaceEmailBranding(row.workspaceId);
    const brand = nativeBrandingProps(branding);
    const reminder = payload.reminder === true;
    const delivered = await send(
      {
        to: payload.recipientEmail,
        subject: reminder
          ? signatureInvitationSubject({
              companyName: brand.companyName,
              documentName: payload.documentName,
              reminder: true,
            })
          : payload.subject ||
            signatureInvitationSubject({
              companyName: brand.companyName,
              documentName: payload.documentName,
            }),
        react: createElement(SignatureInvitation, {
          ...brand,
          recipientName: payload.recipientName ?? "there",
          documentName: payload.documentName,
          requestedBy: payload.senderName,
          message: reminder ? undefined : payload.message,
          expiresOn: payload.expiresAt
            ? formatNoticeDate(payload.expiresAt) || payload.expiresAt
            : "the date shown on the signing page",
          signerPosition:
            payload.signerOrder && payload.signerCount
              ? { order: payload.signerOrder, total: payload.signerCount }
              : undefined,
          signUrl: link,
          reminder,
        }),
        ...options(),
      },
      row.actorId,
    );
    if (!delivered) {
      return fail(
        "Email provider did not accept the native signature invitation.",
      );
    }
    await markSent(delivered);
    return true;
  },
});
