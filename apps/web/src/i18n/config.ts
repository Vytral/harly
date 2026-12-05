import {
  isEmailLocale,
  supportedEmailLocales,
} from "@harly/config/email-locale";

export const locales = supportedEmailLocales;
export type Locale = (typeof locales)[number];
export const defaultLocale: Locale = "en";

export function isLocale(value: string): value is Locale {
  return isEmailLocale(value);
}

/** Each language's name in that language, for language pickers. */
export const localeNativeNames: Record<Locale, string> = {
  en: "English",
  es: "Español",
  "pt-BR": "Português (Brasil)",
  de: "Deutsch",
  fr: "Français",
  "nl-NL": "Nederlands",
};
