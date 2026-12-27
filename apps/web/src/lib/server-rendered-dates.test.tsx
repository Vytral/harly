import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/features/email-outbox/actions", () => ({}));

import { SuppressionList } from "@/features/email-outbox/SuppressionList";

import en from "../../messages/en.json";

const zone = process.env.TZ;
afterEach(() => {
  process.env.TZ = zone;
});

describe("dates rendered by the server", () => {
  // Hydration renders them again in the browser: the text must not depend on the
  // zone of the machine, or React reports a mismatch.
  it("do not depend on the server's zone", () => {
    const render = (tz: string) => {
      process.env.TZ = tz;
      return renderToStaticMarkup(
        <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
          <SuppressionList initial={[{ email: "a@example.com", reason: "bounce", detail: null, createdAt: "2026-01-01T23:30:00.000Z" }] as never} />
        </NextIntlClientProvider>,
      );
    };
    expect(render("Pacific/Auckland")).toBe(render("America/Los_Angeles"));
    expect(render("Pacific/Auckland")).toContain("Jan 1, 2026");
  });
});
