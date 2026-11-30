import { describe, expect, it } from "vitest";

import {
  buildTimeOptions,
  formatTimeLabel,
  parseTime,
  withCurrentValue,
} from "@/components/ui/time-select";

/** Intl may separate the day period with a narrow no-break space. */
const normalize = (value: string) => value.replace(/\s/g, " ");

describe("parseTime", () => {
  it("reads 24h HH:mm", () => {
    expect(parseTime("00:00")).toEqual({ hours: 0, minutes: 0 });
    expect(parseTime("23:59")).toEqual({ hours: 23, minutes: 59 });
  });

  it("rejects anything else", () => {
    expect(parseTime("")).toBeNull();
    expect(parseTime(undefined)).toBeNull();
    expect(parseTime("24:00")).toBeNull();
    expect(parseTime("9:30")).toBeNull();
    expect(parseTime("09:60")).toBeNull();
    expect(parseTime("09:30:00")).toBeNull();
  });
});

describe("buildTimeOptions", () => {
  it("defaults to every 15 minutes across the day", () => {
    const options = buildTimeOptions();
    expect(options).toHaveLength(96);
    expect(options.slice(0, 3)).toEqual(["00:00", "00:15", "00:30"]);
    expect(options.at(-1)).toBe("23:45");
  });

  it("honours a custom step", () => {
    expect(buildTimeOptions(30)).toHaveLength(48);
    expect(buildTimeOptions(60).slice(0, 2)).toEqual(["00:00", "01:00"]);
    expect(buildTimeOptions(45).at(-1)).toBe("23:15");
  });

  it("falls back to 15 minutes for an unusable step", () => {
    expect(buildTimeOptions(0)).toHaveLength(96);
    expect(buildTimeOptions(-5)).toHaveLength(96);
    expect(buildTimeOptions(7.5)).toHaveLength(96);
  });
});

describe("withCurrentValue", () => {
  const options = buildTimeOptions(15);

  it("inserts an off-step value in order", () => {
    const next = withCurrentValue(options, "09:07");
    expect(next).toHaveLength(97);
    expect(next.slice(next.indexOf("09:00"), next.indexOf("09:00") + 3)).toEqual(["09:00", "09:07", "09:15"]);
  });

  it("leaves the list alone for on-step, empty or invalid values", () => {
    expect(withCurrentValue(options, "09:15")).toBe(options);
    expect(withCurrentValue(options, "")).toBe(options);
    expect(withCurrentValue(options, "nine")).toBe(options);
  });
});

describe("formatTimeLabel", () => {
  it("follows the locale's 12h or 24h clock", () => {
    expect(normalize(formatTimeLabel("09:30", "en-US"))).toBe("9:30 AM");
    expect(normalize(formatTimeLabel("13:05", "en-US"))).toBe("1:05 PM");
    expect(normalize(formatTimeLabel("00:00", "en-US"))).toBe("12:00 AM");
    expect(formatTimeLabel("13:05", "de")).toBe("13:05");
    expect(formatTimeLabel("09:30", "en-GB")).toBe("09:30");
    expect(formatTimeLabel("09:30", "de")).toBe("09:30");
  });

  it("returns unparseable input unchanged", () => {
    expect(formatTimeLabel("later", "en-US")).toBe("later");
  });
});
