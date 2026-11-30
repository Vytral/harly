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
const messages = { en, es, "pt-BR": ptBR, de, fr, "nl-NL": nlNL };

/** Locale must belong to the recipient. Unset or unsupported preferences fall back to English. */
export function resolveEmailLocale(
  recipientLocale?: string | null,
): EmailLocale {
  return resolveRecipientEmailLocale(recipientLocale);
}

type MessageTree = { [key: string]: string | MessageTree };

/** `base` with every string `override` defines laid over it, so a key missing from a language shows in English instead of as its key. */
function withEnglishFallback(base: MessageTree, override: MessageTree): MessageTree {
  const merged: MessageTree = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const existing = merged[key];
    merged[key] =
      typeof value === "object" && typeof existing === "object"
        ? withEnglishFallback(existing, value)
        : value;
  }
  return merged;
}

export function emailTranslator(recipientLocale?: string | null) {
  const locale = resolveEmailLocale(recipientLocale);
  return createTranslator({
    locale,
    messages:
      locale === "en"
        ? en
        : (withEnglishFallback(en as MessageTree, messages[locale] as MessageTree) as unknown as typeof en),
  });
}
