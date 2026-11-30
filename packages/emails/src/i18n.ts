import { createTranslator } from "next-intl";
import {
  resolveEmailLocale as resolveRecipientEmailLocale,
  supportedEmailLocales,
  type EmailLocale,
} from "@harly/config/email-locale";
import en from "../messages/en.json";
import es from "../messages/es.json";
import ptBR from "../messages/pt-BR.json";
import de from "../messages/de.json";
import fr from "../messages/fr.json";
import nlNL from "../messages/nl-NL.json";

export const emailLocales = supportedEmailLocales;
const catalogs = { en, es, "pt-BR": ptBR, de, fr, "nl-NL": nlNL };

type Catalog = typeof en;

/**
 * A language catalog laid over English, so a key that has not been translated
 * yet reads in English instead of printing its path.
 */
function withEnglishFallback(locale: keyof typeof catalogs): Catalog {
  const merge = (base: unknown, over: unknown): unknown => {
    if (
      base && over && typeof base === "object" && typeof over === "object" &&
      !Array.isArray(base) && !Array.isArray(over)
    ) {
      const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
      for (const [key, value] of Object.entries(over as Record<string, unknown>)) {
        out[key] = merge(out[key], value);
      }
      return out;
    }
    return over ?? base;
  };
  return merge(en, catalogs[locale]) as Catalog;
}

const messages = Object.fromEntries(
  (Object.keys(catalogs) as Array<keyof typeof catalogs>).map((locale) => [
    locale,
    withEnglishFallback(locale),
  ]),
) as Record<keyof typeof catalogs, Catalog>;

/** Locale must belong to the recipient. Unset or unsupported preferences fall back to English. */
export function resolveEmailLocale(
  recipientLocale?: string | null,
): EmailLocale {
  return resolveRecipientEmailLocale(recipientLocale);
}

export function emailTranslator(recipientLocale?: string | null) {
  const locale = resolveEmailLocale(recipientLocale);
  return createTranslator({
    locale,
    messages: messages[locale],
  });
}
