import { describe, expect, it } from "vitest";

import { bookingRulesSchema, bookingWindow } from "./rules";

const minimal = {
  v: 1,
  type: "technical",
  mode: "video",
  durationMins: 60,
  groups: [{ mode: "all", userIds: ["a"] }],
};

const accepts = (overrides: Record<string, unknown>) =>
  bookingRulesSchema.safeParse({ ...minimal, ...overrides }).success;

describe("bookingRulesSchema", () => {
  it("fills the documented defaults", () => {
    expect(bookingRulesSchema.parse(minimal)).toMatchObject({
      stepMins: 30,
      bufferBeforeMins: 0,
      bufferAfterMins: 15,
      minNoticeMins: 1440,
      horizonDays: 14,
      expiryDays: 14,
      reminderDays: [2, 5],
      maxReschedules: 2,
      changeCutoffMins: 720,
      calendarOutagePolicy: "hold_back",
      groups: [{ observerIds: [] }],
    });
  });

  it.each([
    { v: 2 },
    { durationMins: 4 },
    { durationMins: 481 },
    { durationMins: 30.5 },
    { durationMins: Infinity },
    { stepMins: 1 },
    { bufferAfterMins: -1 },
    { bufferBeforeMins: 241 },
    { minNoticeMins: 43_201 },
    { horizonDays: 61 },
    { expiryDays: 0 },
    { reminderDays: [1, 2, 3, 4, 5, 6] },
    { candidateMessage: "x".repeat(2001) },
    { surprise: true },
    { groups: [] },
    { groups: Array.from({ length: 6 }, (_, i) => ({ mode: "one", userIds: [`u${i}`] })) },
  ])("refuses %o", (overrides) => {
    expect(accepts(overrides)).toBe(false);
  });

  const ids = (prefix: string, length: number) => Array.from({ length }, (_, i) => `${prefix}${i}`);

  it("caps the people of all groups together at 20, observers included", () => {
    const groups = (observers: number) => [
      { mode: "one", userIds: ids("a", 10), observerIds: ids("o", observers) },
      { mode: "one", userIds: ids("b", 5) },
    ];
    expect(accepts({ groups: groups(5) })).toBe(true);
    expect(accepts({ groups: groups(6) })).toBe(false);
  });

  it.each([
    [[{ mode: "all", userIds: ["a", "a"] }]],
    [[{ mode: "all", userIds: ["a"], observerIds: ["a"] }]],
    [[{ mode: "all", userIds: ["a"] }, { mode: "one", userIds: ["a"] }]],
    [[{ mode: "one", userIds: ["a"] }, { mode: "one", userIds: ["a"] }]],
  ])("refuses groups that cannot work: %o", (groups) => {
    expect(accepts({ groups })).toBe(false);
  });

  it("accepts a person in two groups when each can still have their own", () => {
    const groups = [{ mode: "all", userIds: ["a"] }, { mode: "one", userIds: ["a", "b"] }];
    expect(accepts({ groups })).toBe(true);
  });
});

describe("bookingWindow", () => {
  const now = new Date("2027-01-01T00:00:00Z");
  const rules = { minNoticeMins: 1440, horizonDays: 60 };
  const iso = (window: { from: Date; to: Date }) =>
    [window.from, window.to].map((date) => date.toISOString().slice(0, 10));

  it("runs from the notice period to the horizon", () => {
    expect(iso(bookingWindow(rules, now))).toEqual(["2027-01-02", "2027-03-02"]);
  });

  it("clips a request to the policy and to 31 days", () => {
    const requested = { from: new Date("2026-01-01Z"), to: new Date("2028-01-01Z") };
    expect(iso(bookingWindow(rules, now, requested))).toEqual(["2027-01-02", "2027-02-02"]);
  });
});
