import { createElement } from "react";
import { z } from "zod";

import { resolveEmailLocale } from "@harly/config/email-locale";
import { CandidateCareEmail, candidateCareEmailSubject } from "@harly/emails";

import { consentLink, consentPerson } from "@/features/talent-consent/links";
import { liveConsent } from "@/features/talent-consent/service";
import { emailBinding } from "@/features/candidate-links/service";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";

import { defineOutboxKind } from "./define";
import { optional, required } from "./payload";
import { companyNameOf } from "./company";

/** Before a consent lapses: renew or withdraw, and silence lets it lapse. */
export default defineOutboxKind({
  kind: "talent.consent.reminder",
  suppression: "bulk",
  silentFailure: true,
  payload: z.looseObject({
    candidateId: required("Missing candidateId in payload."),
    consentId: required("Missing consentId in payload."),
    recipientEmail: required("Missing recipientEmail in payload."),
    recipientLocale: optional<string | null>(),
  }),
  async check({ row, cancel }, payload) {
    const consent = await liveConsent(row.workspaceId, payload.candidateId);
    const person = await consentPerson(row.workspaceId, payload.candidateId, emailBinding(payload.recipientEmail));
    if (!person || consent?.id !== payload.consentId) {
      return { done: await cancel("Cancelled: that consent is no longer current.") };
    }
    return { data: consent };
  },
  async deliver({ row, send, markSent, fail, candidateOptions }, payload, consent) {
    const link = (action: "renew" | "withdraw") =>
      consentLink({
        workspaceId: row.workspaceId,
        candidateId: payload.candidateId,
        email: payload.recipientEmail,
        action,
        expiresAt: consent.expiresAt,
      });
    const [branding, companyName, url, secondaryUrl] = await Promise.all([
      getWorkspaceEmailBranding(row.workspaceId),
      companyNameOf(row.workspaceId),
      link("renew"),
      link("withdraw"),
    ]);
    const locale = resolveEmailLocale(payload.recipientLocale);
    const content = {
      variant: "consentReminder" as const,
      locale,
      companyName,
      expiresOn: new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(consent.expiresAt),
    };
    const delivered = await send({
      to: payload.recipientEmail,
      subject: candidateCareEmailSubject(content),
      react: createElement(CandidateCareEmail, {
        ...content,
        url,
        secondaryUrl,
        companyLogoUrl: branding.logoUrl ?? undefined,
        hideBranding: branding.hideBranding,
        accentColor: branding.primaryColor ?? undefined,
        socialLinks: branding.socialLinks,
      }),
      ...(await candidateOptions({ email: payload.recipientEmail })),
    });
    if (!delivered) return fail("Email provider did not accept the consent reminder.");
    await markSent(delivered);
    return true;
  },
});
