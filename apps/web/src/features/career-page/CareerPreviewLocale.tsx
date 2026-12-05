"use client";

import { NextIntlClientProvider, useTimeZone } from "next-intl";

import type { Locale } from "@/i18n/config";

import type { CareerPreviewMessages } from "./preview-messages";

/**
 * Renders a career page preview inside the staff app in the career site's
 * language (and the viewer's time zone), the way candidates will see it.
 */
export function CareerPreviewLocale({
  locale,
  messages,
  children,
}: {
  locale: Locale;
  messages: CareerPreviewMessages;
  children: React.ReactNode;
}) {
  const timeZone = useTimeZone();
  return (
    <NextIntlClientProvider locale={locale} messages={messages} timeZone={timeZone}>
      <div lang={locale} className="contents">
        {children}
      </div>
    </NextIntlClientProvider>
  );
}
