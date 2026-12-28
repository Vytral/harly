import { isDemoMode } from "@harly/config";
import { getRequestConfig } from "next-intl/server";
import { cookies, headers } from "next/headers";

import { careerSiteLocaleForPath } from "@/features/career-page/site-locale";
import { REQUEST_PATHNAME_HEADER } from "@/lib/proxy-routes";

import { defaultLocale, isLocale, type Locale } from "./config";
import { messagesFor } from "./catalogs";
import { CANDIDATE_LOCALE_COOKIE, isCandidatePath, storedCandidateLocale } from "./candidate-locale";
import { negotiateLocale } from "./negotiate";

export default getRequestConfig(async () => {
  const requestHeaders = await headers();
  // A public career page (board, job, apply and legal pages) renders in the
  // language its recruiter chose for the career site, for every visitor:
  // chrome, labels, validation, <html lang> and the cookie banner included.
  const careerLocale = await careerSiteLocaleForPath(requestHeaders.get(REQUEST_PATHNAME_HEADER));
  if (careerLocale) return { locale: careerLocale, messages: messagesFor(careerLocale) };

  // On a candidate's pages their own choice comes first, then what is stored
  // for them, so that they never follow or change a team member's language.
  const jar = await cookies();
  const pathname = requestHeaders.get(REQUEST_PATHNAME_HEADER);
  if (isCandidatePath(pathname)) {
    const picked = jar.get(CANDIDATE_LOCALE_COOKIE)?.value;
    const own = picked && isLocale(picked) ? picked : await storedCandidateLocale(pathname);
    if (own) return { locale: own, messages: messagesFor(own) };
  }

  const preference = jar.get("harly_locale")?.value;
  // Saved cookie first; otherwise the browser's Accept-Language; otherwise English.
  // The public demo ignores Accept-Language so every visitor starts in English
  // until they pick a language explicitly.
  const locale: Locale =
    preference && isLocale(preference)
      ? preference
      : isDemoMode()
        ? defaultLocale
        : negotiateLocale(requestHeaders.get("accept-language"));
  return { locale, messages: messagesFor(locale) };
});
