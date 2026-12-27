import { randomBytes } from "node:crypto";
import { createElement } from "react";
import { and, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";

import { resolveEmailLocale } from "@harly/config/email-locale";
import { candidateLinks } from "@harly/db";
import { PortalEmailChange, portalEmailChangeSubject } from "@harly/emails";

import { EMAIL_CHANGE_TTL_MS, hashEmailChangeToken } from "@/features/portal/email-change";
import { greetingName } from "@/lib/email/application-email";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";
import { toHarlyPublicUrl } from "@/lib/public-origin";

import { defineOutboxKind } from "./define";
import { byCandidateEmail } from "./locale";
import { optional, required } from "./payload";

/** `n***@example.test`: enough for the owner to recognise the address. */
const masked = (email: string) => email.replace(/^(.)[^@]*/, "$1***");

/**
 * The emails of an address change. The confirmation link is made here, at
 * delivery, so that only its hash is ever stored.
 */
export default defineOutboxKind({
  kind: "portal.email.change",
  suppression: "transactional",
  localeRecipient: byCandidateEmail,
  payload: z.looseObject({
    variant: z.enum(["confirm", "unavailable", "requested", "changed"]),
    candidateEmail: required("Missing candidateEmail in payload."),
    candidateName: optional(),
    candidateId: required("Missing candidateId in payload."),
    linkId: required("Missing linkId in payload."),
    newEmail: required("Missing newEmail in payload."),
    recipientLocale: optional<string | null>(),
  }),
  async deliver({ row, database, send, markSent, fail, cancel, candidateOptions }, payload) {
    let url: string | undefined;
    if (payload.variant === "confirm") {
      const raw = randomBytes(32).toString("base64url");
      const [live] = await database
        .update(candidateLinks)
        .set({ tokenHash: hashEmailChangeToken(raw), expiresAt: new Date(Date.now() + EMAIL_CHANGE_TTL_MS) })
        .where(
          and(
            eq(candidateLinks.id, payload.linkId),
            eq(candidateLinks.workspaceId, row.workspaceId),
            isNull(candidateLinks.usedAt),
            isNull(candidateLinks.revokedAt),
            gt(candidateLinks.expiresAt, new Date()),
          ),
        )
        .returning({ id: candidateLinks.id });
      if (!live) return cancel("Cancelled: the email change is no longer waiting for confirmation.");
      url = toHarlyPublicUrl(`/portal/email-change/${raw}`);
    }
    const branding = await getWorkspaceEmailBranding(row.workspaceId);
    const locale = resolveEmailLocale(payload.recipientLocale);
    const delivered = await send(
      {
        to: payload.candidateEmail,
        subject: portalEmailChangeSubject({ variant: payload.variant, companyName: branding.name, locale }),
        react: createElement(PortalEmailChange, {
          variant: payload.variant,
          // Nothing about the account goes to an address that has not proved it owns it.
          candidateName: payload.variant === "requested" || payload.variant === "changed" ? greetingName(payload.candidateName) : undefined,
          newEmail: payload.variant === "requested" || payload.variant === "changed" ? masked(payload.newEmail) : undefined,
          confirmUrl: url,
          locale,
          companyName: branding.name,
          companyLogoUrl: branding.logoUrl ?? undefined,
          hideBranding: branding.hideBranding,
          accentColor: branding.primaryColor ?? undefined,
          socialLinks: branding.socialLinks,
        }),
        ...(await candidateOptions({ email: payload.candidateEmail, candidateId: payload.candidateId })),
      },
      row.actorId,
    );
    if (!delivered) return fail("Email provider did not accept the email change message.");
    await markSent(delivered);
    return true;
  },
});
