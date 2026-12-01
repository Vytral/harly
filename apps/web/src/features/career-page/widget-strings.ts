import { messagesFor } from "@/i18n/catalogs";
import type { Locale } from "@/i18n/config";

/**
 * The embed widget's interface text (`labels.careerPage.widget`) in the
 * career site's language. Sent raw with the public jobs API responses; the
 * widget substitutes `{title}` itself.
 */
export function embedWidgetStrings(locale: Locale): Record<string, string> {
  const messages = messagesFor(locale) as {
    labels?: { careerPage?: { widget?: Record<string, string> } };
  };
  return { ...(messages.labels?.careerPage?.widget ?? {}) };
}
