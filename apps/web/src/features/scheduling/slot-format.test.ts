import { describe, expect, it } from "vitest";

import { groupSlots, timeZoneOptions } from "./slot-format";

const at = (...isos: string[]) => isos;

describe("groupSlots", () => {
  it("groups by the viewer's local day, not the UTC one", () => {
    const slots = at("2027-01-12T23:30:00.000Z", "2027-01-13T09:00:00.000Z");
    expect(groupSlots(slots, "Europe/Madrid", "en").map((day) => [day.key, day.times.length])).toEqual([
      ["2027-01-13", 2],
    ]);
    expect(groupSlots(slots, "America/New_York", "en").map((day) => day.key)).toEqual([
      "2027-01-12",
      "2027-01-13",
    ]);
  });

  it("tells the two 02:30 of an autumn night apart", () => {
    // Europe/Madrid leaves summer time on 31 October 2027 at 03:00.
    const [day] = groupSlots(at("2027-10-31T00:30:00.000Z", "2027-10-31T01:30:00.000Z"), "Europe/Madrid", "en-GB");
    expect(day!.offsetChanges).toBe(true);
    expect(day!.times.map((time) => time.label)).toEqual(["02:30 GMT+2", "02:30 GMT+1"]);
  });

  it("shows the offset on a spring day even when every time is after the jump", () => {
    const [day] = groupSlots(at("2027-03-28T10:00:00.000Z"), "Europe/Madrid", "en-GB");
    expect(day).toMatchObject({ offsetChanges: true, times: [{ label: "12:00 GMT+2" }] });
  });

  it("handles a half hour change (Lord Howe)", () => {
    const [day] = groupSlots(at("2027-04-04T01:00:00.000Z"), "Australia/Lord_Howe", "en-GB");
    expect(day!.offsetChanges).toBe(true);
    expect(day!.times[0]!.label).toContain("GMT+10:30");
  });

  it("says nothing about offsets on ordinary days", () => {
    const [day] = groupSlots(at("2027-01-13T09:00:00.000Z"), "Europe/Madrid", "de");
    expect(day).toMatchObject({ offsetChanges: false, times: [{ label: "10:00" }] });
    expect(day!.long).toBe("Mittwoch, 13. Januar");
  });

  it("orders unsorted input", () => {
    const [day] = groupSlots(at("2027-01-13T11:00:00.000Z", "2027-01-13T09:00:00.000Z"), "UTC", "en-GB");
    expect(day!.times.map((time) => time.label)).toEqual(["9:00", "11:00"]);
  });

  it("keeps the current zone selectable even when the runtime does not list it", () => {
    expect(timeZoneOptions("UTC")[0]).toBe("UTC");
    expect(timeZoneOptions("Europe/Madrid")).toContain("Europe/Madrid");
  });
});
