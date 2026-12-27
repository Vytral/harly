import { catalogFor } from "@/i18n/catalogs";
import { locales, type Locale } from "@/i18n/config";

import { ENGLISH_PRESET_COPY, type PresetCopy } from "./config";

/**
 * The builder's seed text (`careerPagePresets` in the message catalogs) in one
 * language, English filling any gap. Read raw rather than through ICU: these
 * strings are stored as the recruiter's starting content, not formatted.
 */
export function presetCopyFor(locale: Locale): PresetCopy {
  const localized = (catalogFor(locale) as { careerPagePresets?: Partial<PresetCopy> }).careerPagePresets;
  return { ...ENGLISH_PRESET_COPY, ...localized };
}

/** Seed text for every language, so the builder can reset in whichever the recruiter picks. */
export function presetCopies(): Record<Locale, PresetCopy> {
  return Object.fromEntries(locales.map((locale) => [locale, presetCopyFor(locale)])) as Record<Locale, PresetCopy>;
}
