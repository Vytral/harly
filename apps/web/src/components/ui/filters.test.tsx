import { describe, expect, it, vi } from "vitest";

import { Filters, activeValues, type FilterDef } from "./filters";
import { render } from "./render-for-test";

const filters: FilterDef<"owner" | "mine" | "tag" | "sort">[] = [
  { kind: "select", key: "owner", label: "Owner", multiple: true, options: [{ value: "me", label: "Me" }, { value: "none", label: "Nobody" }] },
  { kind: "toggle", key: "mine", label: "My candidates" },
  { kind: "select", key: "tag", label: "Tag", optional: true, options: [{ value: "t", label: "Priority" }] },
  { kind: "select", key: "sort", label: "Sort", neutral: "recent", options: [{ value: "recent", label: "Recent" }] },
];

const html = (values: Record<string, string[]>) =>
  render(<Filters filters={filters} values={values} onChange={vi.fn()} onClear={vi.fn()} />);

describe("Filters", () => {
  it("treats the neutral value as no filter", () => {
    expect(activeValues(filters[3]!, "recent")).toEqual([]);
    expect(activeValues(filters[0]!, ["me", "none"])).toEqual(["me", "none"]);
  });

  it("summarises multiple values on the chip and counts filters for the phone button", () => {
    const out = html({ owner: ["me", "none"], mine: ["1"], sort: ["recent"] });
    expect(out).toContain(">Me</span>");
    expect(out).toContain("+1");
    expect(out).toContain('aria-pressed="true"');
    expect(out).toContain("Filters (2)");
    expect(out).toContain("sm:hidden");
    expect(out).toContain("Clear filters");
  });

  it("hides optional filters behind Add filter until they have a value", () => {
    const empty = html({});
    expect(empty).toContain("Add filter");
    expect(empty).not.toContain(">Tag</span>");
    expect(empty).not.toContain("Clear filters");
    expect(html({ tag: ["t"] })).toContain(">Priority</span>");
  });
});
