import { describe, expect, it } from "vitest";

import {
  canonicalDepartments,
  cleanDepartment,
  departmentKey,
  resolveCanonicalDepartment,
} from "./department";

describe("departments", () => {
  it("compares ignoring case and surrounding or repeated spaces", () => {
    expect(departmentKey("  Engineering  ")).toBe(departmentKey("engineering"));
    expect(departmentKey("Customer   Success")).toBe(departmentKey("customer success"));
    expect(departmentKey(null)).toBe("");
  });

  it("lists one entry per department, preferring the most used spelling", () => {
    expect(
      canonicalDepartments(["engineering", "Engineering", "Engineering", "Sales", " sales", null, "  "]),
    ).toEqual(["Engineering", "Sales"]);
  });

  it("breaks a tie by sort order so the suggestion is stable", () => {
    expect(canonicalDepartments(["ops", "Ops"])).toEqual(["Ops"]);
  });

  it("maps what was typed onto the existing spelling", () => {
    expect(resolveCanonicalDepartment("engineering", ["Engineering", "Sales"])).toBe("Engineering");
    expect(resolveCanonicalDepartment("  Data  ", ["Engineering"])).toBe("Data");
    expect(resolveCanonicalDepartment("", ["Engineering"])).toBeUndefined();
  });

  it("cleans whitespace without changing the spelling", () => {
    expect(cleanDepartment("  People   Ops ")).toBe("People Ops");
    expect(cleanDepartment("   ")).toBeUndefined();
  });
});
