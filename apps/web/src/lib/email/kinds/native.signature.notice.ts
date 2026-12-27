import { createElement } from "react";
import { z } from "zod";

import { SignatureNotice } from "@harly/emails";

import { decryptSecret } from "@/lib/crypto";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";
import { buildNativeNotice } from "@/lib/esign/native/notice-content";
import { storage } from "@/lib/storage";
import type { NativeNoticePayload } from "@/lib/esign/native/notice-content";

import { optional, required } from "./payload";
import { appBaseUrl, log } from "./shared";
import { nativeBrandingProps, type EncryptedValue } from "./shared-signature";
import { defineOutboxKind } from "./define";

const INCOMPLETE = "Invalid native signature notice payload.";
export default defineOutboxKind({
  kind: "native.signature.notice",
  payload: z.looseObject({
    recipientEmail: required(INCOMPLETE),
    event: required<NativeNoticePayload["event"]>(INCOMPLETE),
    documentName: required(INCOMPLETE),
    token: optional<EncryptedValue>(),
    recipientName: optional(),
    documentUrl: optional(),
    attachments: optional<NativeNoticePayload["attachments"]>(),
  }),
  async deliver({ row, send, markSent, fail, options }, payload) {
    const branding = await getWorkspaceEmailBranding(row.workspaceId);
    const brand = nativeBrandingProps(branding);
    const content = buildNativeNotice(
      payload as unknown as NativeNoticePayload,
      brand.companyName,
    );
    let cta: { label: string; url: string } | undefined;
    if (content.cta) {
      if (payload.token)
        cta = {
          label: content.cta.label,
          url: `${appBaseUrl()}/sign/${decryptSecret(payload.token)}`,
        };
      else if (payload.documentUrl)
        cta = {
          label: content.cta.label,
          url: `${appBaseUrl()}${payload.documentUrl}`,
        };
    }
    const attachments: Array<{
      filename: string;
      content: Buffer;
      contentType: string;
    }> = [];
    for (const attachment of payload.attachments ?? []) {
      try {
        attachments.push({
          filename: attachment.filename,
          content: await storage.read(attachment.key),
          contentType: attachment.contentType,
        });
      } catch (error) {
        log.warn(
          { error, outboxRowId: row.id },
          "native signature notice attachment could not be read; sending without it",
        );
      }
    }
    const delivered = await send(
      {
        to: payload.recipientEmail,
        subject: content.subject,
        react: createElement(SignatureNotice, {
          ...brand,
          recipientName: payload.recipientName ?? "there",
          heading: content.heading,
          paragraphs: content.paragraphs,
          rows: content.rows,
          cta,
          footnote: content.footnote,
        }),
        ...(attachments.length ? { attachments } : {}),
        ...options(),
      },
      row.actorId,
    );
    if (!delivered)
      return fail("Email provider did not accept the native signature notice.");
    await markSent(delivered);
    return true;
  },
});
