import { describe, expect, it } from "vitest";

import { activeFilters, filterValues, readFilters, writeFilters } from "./url-filters";

const params = (query: string) => new URLSearchParams(query);

describe("readFilters", () => {
  it("reads repeated keys, keeps commas inside a value and accepts old single-value links", () => {
    expect(readFilters(params("stage=a,b&stage=c&role=Engineer&mine=1"), ["stage", "role", "mine", "tag"])).toEqual({
      stage: ["a,b", "c"],
      role: ["Engineer"],
      mine: ["1"],
      tag: [],
    });
  });

  it("drops blanks and duplicates", () => {
    expect(filterValues(["a", "", "a"])).toEqual(["a"]);
    expect(readFilters(params("role=&stage="), ["role", "stage"])).toEqual({ role: [], stage: [] });
  });

  it("lists applied values oldest first", () => {
    expect(activeFilters(params("tag=x&utm=1&owner=me&tag=y"), ["owner", "tag"])).toEqual([
      { key: "tag", value: "x" },
      { key: "owner", value: "me" },
      { key: "tag", value: "y" },
    ]);
  });
});

describe("writeFilters", () => {
  it("keeps unknown params and drops the paging ones", () => {
    const next = writeFilters(params("utm=a&page=3&cursor=zz&stage=s1"), { owner: "me" });
    expect(next.toString()).toBe("utm=a&stage=s1&owner=me");
  });

  it("keeps existing values in place and appends new ones last", () => {
    const next = writeFilters(params("tag=a&owner=me&tag=b"), { tag: ["b", "c"] });
    expect(next.toString()).toBe("owner=me&tag=b&tag=c");
  });

  it("removes a filter with null or an empty list", () => {
    expect(writeFilters(params("tag=a&q=x"), { tag: null }).toString()).toBe("q=x");
    expect(writeFilters(params("tag=a&q=x"), { q: [] }).toString()).toBe("tag=a");
  });

  it("returns the same object when nothing changes, so no history entry and no paging reset", () => {
    const current = params("tag=a&tag=b&page=2");
    expect(writeFilters(current, { tag: ["b", "a"] })).toBe(current);
    expect(writeFilters(current, { owner: null })).toBe(current);
  });

  it("honours custom reset keys", () => {
    expect(writeFilters(params("after=1&page=2"), { q: "a" }, ["after"]).toString()).toBe("page=2&q=a");
  });
});
