import { describe, expect, it } from "vitest";

import {
  DEFAULT_APPLICATION_CONSENT_TEXT,
  DEFAULT_APPLICATION_NOTICE_TEXT,
  resolveApplicationConsentText,
} from "./consent";

describe("resolveApplicationConsentText", () => {
  it("shows the minimal notice when the workspace has no legal pages", () => {
    expect(
      resolveApplicationConsentText({ legalConfigured: false, consentCheckboxText: "Old text" }),
    ).toBe(DEFAULT_APPLICATION_NOTICE_TEXT);
    expect(
      resolveApplicationConsentText({ legalConfigured: null, consentCheckboxText: null }),
    ).toBe(DEFAULT_APPLICATION_NOTICE_TEXT);
  });

  it("uses the workspace checkbox text once legal pages exist", () => {
    expect(
      resolveApplicationConsentText({
        legalConfigured: true,
        consentCheckboxText: "  I accept Acme's terms.  ",
      }),
    ).toBe("I accept Acme's terms.");
  });

  it("falls back to the default checkbox text when legal pages exist but no text was set", () => {
    expect(
      resolveApplicationConsentText({ legalConfigured: true, consentCheckboxText: "   " }),
    ).toBe(DEFAULT_APPLICATION_CONSENT_TEXT);
  });
});
