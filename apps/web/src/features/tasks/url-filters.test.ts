import { describe, expect, it } from "vitest";

import { parseTaskFilters, serializeTaskFilters } from "./url-filters";

const parse = (query: string) => parseTaskFilters(new URLSearchParams(query));
const none = { q: "", owner: [], priority: [], status: [], due: [], kind: [] };

describe("parseTaskFilters", () => {
  it("defaults to no filters", () => {
    expect(parse("")).toEqual(none);
  });

  it("reads the Home 'Tasks due' link and the open-tasks link", () => {
    expect(parse("owner=me&due=overdue,today")).toEqual({ ...none, owner: ["me"], due: ["overdue", "today"] });
    expect(parse("owner=me&status=pending,in_progress").status).toEqual(["pending", "in_progress"]);
  });

  it("reads repeated keys like comma lists, in a canonical order", () => {
    expect(parse("due=today&due=overdue&priority=low&priority=urgent&kind=follow_up&owner=a&owner=b")).toEqual({
      ...none,
      owner: ["a", "b"],
      priority: ["low", "urgent"],
      due: ["overdue", "today"],
      kind: ["follow_up"],
    });
  });

  it("ignores unknown values and keeps the old assignee key", () => {
    expect(parse("due=bogus&status=nope&priority=bogus&kind=x")).toEqual(none);
    expect(parse("assignee=someone").owner).toEqual(["someone"]);
    expect(parse("owner=all").owner).toEqual([]);
  });

  it("serializes to a form it reads back", () => {
    const filter = parse("q=call&owner=me&status=pending,completed&due=no_due");
    expect(parse(serializeTaskFilters(filter))).toEqual(filter);
    expect(serializeTaskFilters(parse("view=board&task=1"))).toBe("");
  });
});
