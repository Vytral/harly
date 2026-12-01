import { describe, expect, it } from "vitest";

import { FILTER_ALL, filterChipChoices } from "./data-table";

describe("filterChipChoices", () => {
  it("drops the All sentinel when the chip injects All itself", () => {
    expect(filterChipChoices([FILTER_ALL, "owner-1", "owner-2"])).toEqual(["owner-1", "owner-2"]);
  });

  it("keeps a caller's own neutral value", () => {
    expect(filterChipChoices(["all", "high", "low"], "all")).toEqual(["all", "high", "low"]);
    expect(filterChipChoices([FILTER_ALL, "stage-1"], FILTER_ALL)).toEqual([FILTER_ALL, "stage-1"]);
  });

  it("lists each option once", () => {
    expect(filterChipChoices(["a", "b", "a"])).toEqual(["a", "b"]);
  });
});
