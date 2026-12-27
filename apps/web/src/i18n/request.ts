import { isDemoMode } from "@harly/config";
import { getRequestConfig } from "next-intl/server";
import { cookies, headers } from "next/headers";

import { careerSiteLocaleForPath } from "@/features/career-page/site-locale";
import { scheduleLocaleForPath } from "@/features/scheduling/public-locale";
import { REQUEST_PATHNAME_HEADER } from "@/lib/proxy-routes";

import { defaultLocale, isLocale, type Locale } from "./config";
import { messagesFor } from "./catalogs";
import { negotiateLocale } from "./negotiate";

export default getRequestConfig(async () => {
  const requestHeaders = await headers();
  // A public career page (board, job, apply and legal pages) renders in the
  // language its recruiter chose for the career site, for every visitor:
  // chrome, labels, validation, <html lang> and the cookie banner included.
  const careerLocale = await careerSiteLocaleForPath(requestHeaders.get(REQUEST_PATHNAME_HEADER));
  if (careerLocale) return { locale: careerLocale, messages: messagesFor(careerLocale) };

  const preference = (await cookies()).get("harly_locale")?.value;
  // Saved cookie first; otherwise the browser's Accept-Language; otherwise English.
  // The public demo ignores Accept-Language so every visitor starts in English
  // until they pick a language explicitly.
  // A booking link opens in the candidate's stored language until they pick one.
  const locale: Locale =
    preference && isLocale(preference)
      ? preference
      : ((await scheduleLocaleForPath(requestHeaders.get(REQUEST_PATHNAME_HEADER))) ??
        (isDemoMode()
          ? defaultLocale
          : negotiateLocale(requestHeaders.get("accept-language"))));
  return { locale, messages: messagesFor(locale) };
});
