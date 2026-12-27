import { describe, expect, it } from "vitest";

import { deliverableAt, nextDigestAt, quietEndsAt, type DeliverySchedule } from "./schedule";

const schedule = (change: Partial<DeliverySchedule> = {}): DeliverySchedule => ({
  timeZone: "Europe/Madrid",
  digestMinute: 480,
  digestDays: null,
  quietStart: null,
  quietEnd: null,
  ...change,
});
const at = (iso: string) => new Date(iso);
const night = schedule({ quietStart: 20 * 60, quietEnd: 8 * 60 });

describe("quiet hours", () => {
  it("are read on the member's clock and may cross midnight", () => {
    // 2027-01-12 is in winter: Madrid is UTC+1.
    expect(quietEndsAt(at("2027-01-12T18:59:00Z"), night)).toBeNull();
    expect(quietEndsAt(at("2027-01-12T19:00:00Z"), night)).toEqual(at("2027-01-13T07:00:00Z"));
    expect(quietEndsAt(at("2027-01-13T06:59:00Z"), night)).toEqual(at("2027-01-13T07:00:00Z"));
    expect(quietEndsAt(at("2027-01-13T07:00:00Z"), night)).toBeNull();
    const lunch = schedule({ quietStart: 13 * 60, quietEnd: 14 * 60 });
    expect(quietEndsAt(at("2027-01-12T12:30:00Z"), lunch)).toEqual(at("2027-01-12T13:00:00Z"));
    expect(quietEndsAt(at("2027-01-12T13:00:00Z"), lunch)).toBeNull();
    expect(quietEndsAt(at("2027-01-12T23:00:00Z"), schedule())).toBeNull();
    expect(deliverableAt(at("2027-01-12T10:00:00Z"), night)).toEqual(at("2027-01-12T10:00:00Z"));
  });

  it("keep the wall-clock end across a daylight saving change", () => {
    // Clocks go forward on 2027-03-28 and back on 2027-10-31.
    expect(quietEndsAt(at("2027-03-27T22:00:00Z"), night)).toEqual(at("2027-03-28T06:00:00Z"));
    expect(quietEndsAt(at("2027-10-30T22:00:00Z"), night)).toEqual(at("2027-10-31T07:00:00Z"));
  });
});

describe("the next digest", () => {
  it("is the next allowed day at the chosen local time", () => {
    expect(nextDigestAt(at("2027-01-12T06:59:00Z"), schedule())).toEqual(at("2027-01-12T07:00:00Z"));
    expect(nextDigestAt(at("2027-01-12T07:00:00Z"), schedule())).toEqual(at("2027-01-13T07:00:00Z"));
    // Friday afternoon, working days only: Monday.
    const working = schedule({ digestDays: [1, 2, 3, 4, 5] });
    expect(nextDigestAt(at("2027-01-15T12:00:00Z"), working)).toEqual(at("2027-01-18T07:00:00Z"));
    // Weekly, asked on its own day after the time: a week later.
    const weekly = schedule({ digestDays: [2] });
    expect(nextDigestAt(at("2027-01-12T12:00:00Z"), weekly)).toEqual(at("2027-01-19T07:00:00Z"));
  });

  it("stays at 08:00 across daylight saving and in zones far from UTC", () => {
    expect(nextDigestAt(at("2027-03-27T12:00:00Z"), schedule())).toEqual(at("2027-03-28T06:00:00Z"));
    expect(nextDigestAt(at("2027-10-30T12:00:00Z"), schedule())).toEqual(at("2027-10-31T07:00:00Z"));
    const auckland = schedule({ timeZone: "Pacific/Auckland" });
    // Already the 13th there.
    expect(nextDigestAt(at("2027-01-12T12:00:00Z"), auckland)).toEqual(at("2027-01-12T19:00:00Z"));
  });

  it("moves a time the clocks skip forward, and leaves quiet hours first", () => {
    const early = schedule({ digestMinute: 150 });
    expect(nextDigestAt(at("2027-03-27T12:00:00Z"), early)).toEqual(at("2027-03-28T01:30:00Z"));
    expect(nextDigestAt(at("2027-01-12T12:00:00Z"), { ...night, digestMinute: 7 * 60 })).toEqual(
      at("2027-01-13T07:00:00Z"),
    );
  });
});
