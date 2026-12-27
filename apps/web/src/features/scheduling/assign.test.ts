import { describe, expect, it } from "vitest";

import { canStaff, chooseAssignment, type AssigneeLoad } from "./assign";
import type { BookingGroup } from "./rules";

const all = (...userIds: string[]): BookingGroup => ({ mode: "all", userIds, observerIds: [] });
const one = (...userIds: string[]): BookingGroup => ({ mode: "one", userIds, observerIds: [] });
const load = (upcomingCount: number, last?: string): AssigneeLoad => ({
  upcomingCount,
  lastAssignedAt: last ? new Date(last) : null,
});

const pick = (loads: Record<string, AssigneeLoad>, userIds = ["a", "b", "c"]) =>
  chooseAssignment([one(...userIds)], [userIds], new Map(Object.entries(loads)))?.interviewerId;

describe("canStaff", () => {
  it("finds distinct people by reassigning earlier picks", () => {
    expect(canStaff([["a", "b"], ["a"]], new Set())).toBe(true);
    expect(canStaff([["a"], ["a"]], new Set())).toBe(false);
    expect(canStaff([["a"]], new Set(["a"]))).toBe(false);
  });
});

describe("chooseAssignment", () => {
  it("prefers the fewest upcoming interviews", () => {
    expect(pick({ a: load(2), b: load(1), c: load(3) })).toBe("b");
  });

  it("then the one picked longest ago, never picked first", () => {
    expect(pick({ a: load(1, "2027-01-02"), b: load(1, "2027-01-01"), c: load(2) })).toBe("b");
    expect(pick({ a: load(0, "2027-01-02"), b: load(0), c: load(0, "2026-01-01") })).toBe("b");
  });

  it("then the user id, whatever the order given", () => {
    expect(pick({}, ["c", "a", "b"])).toBe("a");
  });

  it("does not take a person a later group needs", () => {
    const groups = [one("a", "b"), one("a")];
    expect(chooseAssignment(groups, [["a", "b"], ["a"]], new Map())).toEqual({
      interviewerId: "b",
      panelIds: ["a"],
      observerIds: [],
    });
  });

  it("leads with the first group and keeps observers apart", () => {
    const groups = [all("m", "n"), { ...one("a", "b"), observerIds: ["o", "o2"] }];
    expect(chooseAssignment(groups, [["m", "n"], ["a", "b"]], new Map([["a", load(1)]]))).toEqual({
      interviewerId: "m",
      panelIds: ["n", "b"],
      observerIds: ["o", "o2"],
    });
  });

  it("returns null when the groups cannot be staffed", () => {
    expect(chooseAssignment([all("a"), one("a")], [["a"], ["a"]], new Map())).toBeNull();
    expect(chooseAssignment([one("a")], [[]], new Map())).toBeNull();
  });
});
