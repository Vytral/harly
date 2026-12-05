import { describe, expect, it } from "vitest";

import { DEFAULT_STAGE_SLA_DAYS, daysInStage, effectiveSlaDays, isOverSla } from "./sla";

const now = new Date("2026-06-30T12:00:00Z");
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

describe("stage SLA", () => {
  it("uses the stage SLA when set and the default otherwise", () => {
    expect(effectiveSlaDays(3)).toBe(3);
    expect(effectiveSlaDays(null)).toBe(DEFAULT_STAGE_SLA_DAYS);
    expect(effectiveSlaDays(undefined)).toBe(DEFAULT_STAGE_SLA_DAYS);
    expect(effectiveSlaDays(0)).toBe(DEFAULT_STAGE_SLA_DAYS);
  });

  it("counts whole days in stage", () => {
    expect(daysInStage(daysAgo(2.5), now)).toBe(2);
    expect(daysInStage(new Date(now.getTime() + 1000), now)).toBe(0);
  });

  it("is over SLA once the SLA has fully elapsed", () => {
    const base = { status: "active", now } as const;
    expect(isOverSla({ ...base, enteredAt: daysAgo(2), slaDays: 3 })).toBe(false);
    expect(isOverSla({ ...base, enteredAt: daysAgo(3), slaDays: 3 })).toBe(true);
    expect(isOverSla({ ...base, enteredAt: daysAgo(13), slaDays: null })).toBe(false);
    expect(isOverSla({ ...base, enteredAt: daysAgo(14), slaDays: null })).toBe(true);
  });

  it("never flags a finished application", () => {
    expect(isOverSla({ status: "hired", enteredAt: daysAgo(90), slaDays: 1, now })).toBe(false);
  });
});
