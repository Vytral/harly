import { describe, expect, it } from "vitest";

import { ANY, activeJobFilterCount, clearJobFilters, parseJobFilters, withJobFilter } from "./list-filters";

const parse = (query: string) => parseJobFilters(new URLSearchParams(query));

describe("parseJobFilters", () => {
  it("defaults to no filters, most recent first", () => {
    expect(parse("")).toEqual({ q: "", status: ANY, dept: ANY, type: ANY, workplace: ANY, sort: "recent" });
  });

  it("reads every filter from the URL", () => {
    expect(parse("q=design&status=open&dept=Sales&type=contract&workplace=hybrid&sort=applicants")).toEqual({
      q: "design",
      status: "open",
      dept: "Sales",
      type: "contract",
      workplace: "hybrid",
      sort: "applicants",
    });
  });

  it("ignores values outside the known sets", () => {
    expect(parse("status=pending&type=freelance&workplace=moon&sort=random")).toEqual({
      q: "",
      status: ANY,
      dept: ANY,
      type: ANY,
      workplace: ANY,
      sort: "recent",
    });
  });
});

describe("withJobFilter", () => {
  it("sets a filter and keeps the others, including params it does not own", () => {
    const next = withJobFilter(new URLSearchParams("view=trash&status=open"), "dept", "Sales");
    expect(next.get("view")).toBe("trash");
    expect(next.get("status")).toBe("open");
    expect(next.get("dept")).toBe("Sales");
  });

  it("drops the key when the value is the neutral one", () => {
    expect(withJobFilter(new URLSearchParams("status=open"), "status", ANY).toString()).toBe("");
    expect(withJobFilter(new URLSearchParams("sort=oldest"), "sort", "recent").toString()).toBe("");
    expect(withJobFilter(new URLSearchParams("q=abc"), "q", "  ").toString()).toBe("");
  });
});

describe("clearJobFilters", () => {
  it("removes the filters but keeps the sort and unrelated params", () => {
    const next = clearJobFilters(new URLSearchParams("q=a&status=open&dept=Sales&type=contract&workplace=remote&sort=title&x=1"));
    expect(next.toString()).toBe("sort=title&x=1");
  });
});

describe("activeJobFilterCount", () => {
  it("counts filters, not the sort", () => {
    expect(activeJobFilterCount(parse("sort=title"))).toBe(0);
    expect(activeJobFilterCount(parse("q=a&status=open&dept=Sales"))).toBe(3);
  });
});
