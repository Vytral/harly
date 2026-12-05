import { describe, expect, it } from "vitest";

import { normalizeViewName, sanitizeViewQuery, savedViewHref } from "./shared";

describe("saved view query", () => {
  it("keeps only the filters of the surface, in a canonical order", () => {
    expect(
      sanitizeViewQuery("candidates", "?page=3&stage=Interview&application=abc&q=ada&mine=1&view=trash"),
    ).toBe("q=ada&stage=Interview&mine=1");
    expect(
      sanitizeViewQuery("pipeline", "job=j1&view=board&hideEmpty=1&page=2&stalled=1&dept=x"),
    ).toBe("job=j1&view=board&hideEmpty=1&stalled=1");
  });

  it("drops empty values and caps long ones", () => {
    expect(sanitizeViewQuery("candidates", "q=&tag=%20")).toBe("");
    expect(sanitizeViewQuery("candidates", `q=${"a".repeat(300)}`)).toBe(`q=${"a".repeat(100)}`);
  });

  it("normalises names and builds links", () => {
    expect(normalizeViewName("  My   hot \n leads ")).toBe("My hot leads");
    expect(savedViewHref("candidates", "")).toBe("/dashboard/candidates");
    expect(savedViewHref("pipeline", "job=j1")).toBe("/dashboard/pipeline?job=j1");
  });
});
