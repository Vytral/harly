import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { translatorFor } from "@/i18n/translator";

import { localizePortalNotification, portalNotificationKey, readPortalParams } from "./notification-copy";

function translate(locale: string) {
  // next-intl translators carry `has`; `translatorFor` types them as plain functions.
  return translatorFor(locale, "labels.portalNotifications") as unknown as Parameters<
    typeof localizePortalNotification
  >[1];
}

describe("portal notification copy", () => {
  it("derives the catalog key from the stored type", () => {
    expect(portalNotificationKey("application_rejected")).toBe("applicationRejected");
    expect(portalNotificationKey("offer.sent")).toBe("offerSent");
    expect(portalNotificationKey("interview_scheduled")).toBe("interviewScheduled");
  });

  it("translates a row with params into the candidate's language", () => {
    const row = {
      type: "application_rejected",
      title: "Application for Engineer not selected",
      body: "We appreciate your interest.",
      params: { jobTitle: "Ingeniera" },
    };
    expect(localizePortalNotification(row, translate("en"), "en").title).toBe(
      "Application for Ingeniera not selected",
    );
    // Locales without the key fall back to English through the merged catalog.
    expect(localizePortalNotification(row, translate("es"), "es").title).toContain("Ingeniera");
  });

  it("keeps the stored English text for rows written before localization", () => {
    const legacy = {
      type: "application_rejected",
      title: "Application for Engineer not selected",
      body: "We appreciate your interest.",
      params: null,
    };
    expect(localizePortalNotification(legacy, translate("de"), "de")).toEqual({
      title: legacy.title,
      body: legacy.body,
    });
  });

  it("keeps the stored text for a type the catalog does not know", () => {
    const row = { type: "something_new", title: "Hello", body: null, params: { a: 1 } };
    expect(localizePortalNotification(row, translate("en"), "en")).toEqual({ title: "Hello", body: null });
  });

  it("formats an interview time in the candidate's language and the interview's zone", () => {
    const row = {
      type: "interview_scheduled",
      title: "Interview scheduled",
      body: "Your interview is scheduled for 2026-11-04T14:00:00.000Z.",
      params: { whenIso: "2026-11-04T14:00:00.000Z", timeZone: "Europe/Madrid" },
    };
    const english = localizePortalNotification(row, translate("en"), "en");
    expect(english.body).toBe("Your interview is scheduled for Wed, 4 Nov 2026, 3:00 PM (Europe/Madrid).");
  });

  it("reads only strings and numbers from stored params", () => {
    expect(readPortalParams({ a: "x", b: 2, c: { nested: true }, d: null })).toEqual({ a: "x", b: 2 });
    expect(readPortalParams(null)).toBeNull();
    expect(readPortalParams([1, 2])).toBeNull();
  });
});
