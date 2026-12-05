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
 * `over` laid over `base`, key by key, so a key `over` lacks keeps the `base`
 * text. Used to lay each language over English: an untranslated key reads in
 * English instead of printing its path.
 */
export function overlayCatalog<T>(base: T, over: unknown): T {
  const merge = (left: unknown, right: unknown): unknown => {
    if (
      left && right && typeof left === "object" && typeof right === "object" &&
      !Array.isArray(left) && !Array.isArray(right)
    ) {
      const out: Record<string, unknown> = { ...(left as Record<string, unknown>) };
      for (const [key, value] of Object.entries(right as Record<string, unknown>)) {
        out[key] = merge(out[key], value);
      }
      return out;
    }
    return right ?? left;
  };
  return merge(base, over) as T;
}

const messages = Object.fromEntries(
  (Object.keys(catalogs) as Array<keyof typeof catalogs>).map((locale) => [
    locale,
    overlayCatalog<Catalog>(en, catalogs[locale]),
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
