import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";

import de from "../../../messages/de.json";
import en from "../../../messages/en.json";

export function render(node: ReactNode, locale: "en" | "de" = "en"): string {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "de" ? de : en} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );
}
