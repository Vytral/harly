import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { messagesFor } from "@/i18n/catalogs";
import { locales } from "@/i18n/config";

import { PortalExpectation } from "./PortalExpectation";

type Props = Parameters<typeof PortalExpectation>[0];

const props: Props = {
  nextStep: "A 45 minute call with the team lead.",
  days: 7,
  enteredAt: new Date("2026-06-01T10:00:00Z"),
  now: new Date("2026-06-03T10:00:00Z"),
  company: "Northwind",
  timeZone: "UTC",
};

const html = (overrides: Partial<Props> = {}, locale: (typeof locales)[number] = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={messagesFor(locale)} timeZone="UTC">
      <PortalExpectation {...props} {...overrides} />
    </NextIntlClientProvider>,
  );

describe("PortalExpectation", () => {
  it("says what happens next and by when, as a description list", () => {
    const out = html();
    expect(out).toContain("<dl");
    expect(out).toContain("A 45 minute call with the team lead.");
    expect(out).toContain("Northwind usually replies within 7 days. Expect news by Mon, Jun 8.");
  });

  it("shows neutral text and no date once the date passed", () => {
    const out = html({ now: new Date("2026-06-09T10:00:00Z") });
    expect(out).toContain("Your application is still open.");
    expect(out).not.toMatch(/Jun|7 days|overdue|late|longer/i);
  });

  it("renders nothing with nothing configured, and no date without a response time", () => {
    expect(html({ nextStep: null, days: null, enteredAt: null })).toBe("");
    expect(html({ days: null })).not.toContain("Expect news");
  });

  it("uses the stored time zone on the server, UTC when there is none", () => {
    const enteredAt = new Date("2026-06-01T23:30:00Z");
    expect(html({ enteredAt, timeZone: "Pacific/Auckland" })).toContain("Jun 9");
    expect(html({ enteredAt, timeZone: "not/a-zone" })).toContain("Jun 8");
  });

  it("has its own words and dates in every language", () => {
    const english = html();
    for (const locale of locales.filter((entry) => entry !== "en")) {
      const out = html({}, locale);
      expect(out, locale).not.toBe(english);
      expect(out, locale).not.toContain("Expect news");
    }
  });
});
