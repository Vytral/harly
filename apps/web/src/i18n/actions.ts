"use server";

import { cookies, headers } from "next/headers";

import { REQUEST_PATHNAME_HEADER } from "@/lib/proxy-routes";

import { CANDIDATE_LOCALE_COOKIE, isCandidatePath, rememberCandidateLocale } from "./candidate-locale";
import { isLocale } from "./config";

export async function setLocale(locale: string) {
  if (!isLocale(locale)) throw new Error("Invalid locale");
  (await cookies()).set("harly_locale", locale, {
    path: "/", httpOnly: true, sameSite: "lax",
    secure: process.env.NODE_ENV === "production", maxAge: 60 * 60 * 24 * 365,
  });
}

/**
 * A candidate's choice, on the portal and on pages opened from a personal link.
 * It is remembered in this browser and, when the page says who they are, on
 * their record, which is what emails are written in.
 */
export async function setCandidateLocale(locale: string) {
  if (!isLocale(locale)) throw new Error("Invalid locale");
  const pathname = (await headers()).get(REQUEST_PATHNAME_HEADER);
  if (!isCandidatePath(pathname)) throw new Error("Not a candidate page");
  (await cookies()).set(CANDIDATE_LOCALE_COOKIE, locale, {
    path: "/", httpOnly: true, sameSite: "lax",
    secure: process.env.NODE_ENV === "production", maxAge: 60 * 60 * 24 * 365,
  });
  await rememberCandidateLocale(pathname, locale);
}
