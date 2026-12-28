import { NextIntlClientProvider } from "next-intl";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import en from "../../../messages/en.json";
import { accommodationHref, readAccommodationContact, type AccommodationContact } from "./accommodation-contact";
import { AccommodationContactNote } from "./AccommodationContactNote";
import { HiringNotices } from "./HiringNotices";

const html = (element: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(
    createElement(NextIntlClientProvider, { locale: "en", messages: en, timeZone: "UTC", children: element }),
  );

describe("the accommodation contact", () => {
  it("builds only safe links", () => {
    expect(accommodationHref("email", "access@example.test")).toBe("mailto:access@example.test");
    expect(accommodationHref("phone", "+1 (555) 010-2000")).toBe("tel:+15550102000");
    expect(accommodationHref("url", "https://example.test/adjustments")).toBe("https://example.test/adjustments");
    for (const value of [
      "http://example.test",
      "javascript:alert(1)",
      "data:text/html,x",
      "//example.test",
      "https://user:secret@example.test",
      "https://exa\nmple.test",
      "https://example.test\\@evil.test",
    ]) {
      expect(accommodationHref("url", value), value).toBeNull();
    }
    expect(accommodationHref("email", "access@example.test?bcc=x@example.test")).toBeNull();
    expect(accommodationHref("email", "not an address")).toBeNull();
    expect(accommodationHref("phone", "call us")).toBeNull();
    expect(accommodationHref("phone", "1;ext=2")).toBeNull();
  });

  it("shows nothing when nothing is configured, and drops a value that is no longer safe", () => {
    expect(readAccommodationContact({ text: "  ", channel: null, value: null })).toBeNull();
    expect(readAccommodationContact({ text: null, channel: "url", value: "javascript:alert(1)" })).toBeNull();
    expect(readAccommodationContact({ text: "Ask us", channel: "url", value: "http://example.test" })).toEqual({
      text: "Ask us",
      channel: null,
      value: null,
    });
  });

  const link: AccommodationContact = { text: "Ask us", channel: "url", value: "https://example.test/a" };

  it("opens a web page without handing over the portal page", () => {
    const markup = html(createElement(AccommodationContactNote, { contact: link }));
    expect(markup).toContain('rel="noopener noreferrer"');
    expect(markup).toContain('target="_blank"');
    expect(markup).not.toMatch(/<(input|textarea|form|button)/);
  });

  it("sits under the accommodation notice and leaves the notice as it was", () => {
    const notices = [{ kind: "accommodation" as const, text: "We accommodate." }];
    const without = html(createElement(HiringNotices, { notices }));
    const withContact = html(createElement(HiringNotices, { notices, accommodationContact: link }));
    expect(without).not.toContain("Need an adjustment?");
    expect(withContact).toContain("Need an adjustment?");
    expect(withContact).toContain(without.slice(0, without.indexOf("</div></aside>")));
    expect(
      html(createElement(HiringNotices, { notices: [{ kind: "privacy", text: "x" }], accommodationContact: link })),
    ).not.toContain("Need an adjustment?");
  });
});
