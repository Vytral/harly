import { describe, expect, it } from "vitest";

import {
  assertOfferTerms,
  canDownloadOfferLetter,
  hashOfferTerms,
  offerHasExpired,
  offerMatchesTerms,
  parseOfferTermsSnapshot,
  serializeOfferTermsSnapshot,
  snapshotOfferTerms,
} from "./core";

const future = (days: number) => new Date(Date.now() + days * 86_400_000);
const past = (days: number) => new Date(Date.now() - days * 86_400_000);

describe("assertOfferTerms", () => {
  it("accepts a minimal offer with no salary and no dates", () => {
    expect(
      assertOfferTerms({
        salaryAmount: null,
        currency: null,
        salaryPeriod: null,
        startDate: null,
        expiresAt: null,
      }),
    ).toEqual({ ok: true });
  });

  it("accepts a respond-by date before the start date", () => {
    expect(
      assertOfferTerms({
        salaryAmount: 120_000,
        currency: "USD",
        salaryPeriod: "annual",
        startDate: future(60),
        expiresAt: future(30),
      }),
    ).toEqual({ ok: true });
  });

  it("accepts a respond-by on the start day itself, end of day in the workspace zone", () => {
    const now = new Date("2026-06-01T10:00:00Z");
    expect(
      assertOfferTerms(
        {
          salaryAmount: null,
          currency: null,
          salaryPeriod: null,
          startDate: new Date("2026-07-01T12:00:00Z"),
          expiresAt: new Date("2026-07-02T06:59:59.999Z"),
        },
        { timeZone: "America/Los_Angeles", now },
      ),
    ).toEqual({ ok: true });
  });

  it("rejects a respond-by date after the start date", () => {
    const result = assertOfferTerms({
      salaryAmount: null,
      currency: null,
      salaryPeriod: null,
      startDate: future(30),
      expiresAt: future(60),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("respondByAfterStart");
      expect(result.message).toMatch(/on or before the start date/i);
    }
  });

  it("rejects a respond-by date in the past", () => {
    const result = assertOfferTerms({
      salaryAmount: null,
      currency: null,
      salaryPeriod: null,
      startDate: null,
      expiresAt: past(1),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("respondByInPast");
  });

  it("rejects a currency that is not ISO 4217", () => {
    const result = assertOfferTerms({
      salaryAmount: 100,
      currency: "DOLLARS",
      salaryPeriod: "annual",
      startDate: null,
      expiresAt: null,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("currencyInvalid");
  });

  it("rejects currency/period without a salary amount", () => {
    const result = assertOfferTerms({
      salaryAmount: null,
      currency: "USD",
      salaryPeriod: null,
      startDate: null,
      expiresAt: null,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/salary amount/i);
  });

  it("rejects period without a salary amount even when currency is null", () => {
    const result = assertOfferTerms({
      salaryAmount: null,
      currency: null,
      salaryPeriod: "annual",
      startDate: null,
      expiresAt: null,
    });
    expect(result.ok).toBe(false);
  });
});

describe("hashOfferTerms", () => {
  const base = {
    title: "Engineer",
    salaryAmount: 100,
    currency: "USD",
    salaryPeriod: "annual" as const,
    equity: null,
    startDate: null,
    expiresAt: null,
    notes: null,
  };
  it("is stable and changes with every term", () => {
    expect(hashOfferTerms(base)).toBe(hashOfferTerms({ ...base }));
    expect(hashOfferTerms({ ...base, notes: "x" })).not.toBe(hashOfferTerms(base));
    expect(hashOfferTerms({ ...base, expiresAt: future(1) })).not.toBe(hashOfferTerms(base));
  });
});

describe("offerHasExpired", () => {
  it("returns false when no expiry is set", () => {
    expect(offerHasExpired(null)).toBe(false);
  });

  it("returns true for a past date", () => {
    expect(offerHasExpired(past(1))).toBe(true);
  });

  it("returns false for a future date", () => {
    expect(offerHasExpired(future(1))).toBe(false);
  });
});

describe("canDownloadOfferLetter", () => {
  it("keeps draft and withdrawn PDFs out of generic download paths", () => {
    expect(canDownloadOfferLetter("draft", null)).toBe(false);
    expect(canDownloadOfferLetter("draft", "placement")).toBe(true);
    expect(canDownloadOfferLetter("withdrawn", "placement")).toBe(false);
    expect(canDownloadOfferLetter("sent", null)).toBe(true);
  });
});

describe("offer term snapshots", () => {
  it("freezes all terms and detects an edit before delivery", () => {
    const startDate = future(30);
    const snapshot = snapshotOfferTerms({
      title: "Engineer",
      salaryAmount: 120_000,
      currency: "USD",
      salaryPeriod: "annual",
      equity: null,
      startDate,
      expiresAt: future(60),
      notes: "Remote",
    });

    expect(offerMatchesTerms(snapshot, snapshot)).toBe(true);
    expect(
      offerMatchesTerms({ ...snapshot, title: "Staff Engineer" }, snapshot),
    ).toBe(false);
    expect(
      offerMatchesTerms({ ...snapshot, startDate: new Date(startDate.getTime() + 1) }, snapshot),
    ).toBe(false);
    expect(offerMatchesTerms(parseOfferTermsSnapshot(serializeOfferTermsSnapshot(snapshot))!, snapshot)).toBe(true);
  });
});
