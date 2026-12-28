import type { AbstractIntlMessages } from "next-intl";

import { messagesFor } from "@/i18n/catalogs";
import type { Locale } from "@/i18n/config";

/**
 * Message namespaces a rendered career page reads (templates, job pages,
 * enum labels, cookie and embed consent). The staff app's builder and job
 * previews render the page in the career site's language, not the
 * recruiter's, through a nested NextIntlClientProvider fed with this subset.
 */
const CAREER_PAGE_NAMESPACES = [
  ["features", "careerPage"],
  ["features", "jobAlerts"],
  ["features", "legal"],
  ["labels", "careerPage"],
  ["labels", "enums"],
  ["labels", "legal"],
  ["ui", "cookieConsentBanner"],
  ["ui", "cookiePreferencesButton"],
  ["ui", "thirdPartyEmbed"],
] as const;

export type CareerPreviewMessages = AbstractIntlMessages;

export function careerPreviewMessages(locale: Locale): CareerPreviewMessages {
  const all = messagesFor(locale) as Record<string, Record<string, unknown>>;
  const subset: Record<string, Record<string, unknown>> = {};
  for (const [group, namespace] of CAREER_PAGE_NAMESPACES) {
    const value = all[group]?.[namespace];
    if (value !== undefined) (subset[group] ??= {})[namespace] = value;
  }
  return subset as AbstractIntlMessages;
}
