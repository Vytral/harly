import { describe, expect, it } from "vitest";

import { inferMode, inferType } from "./cal-booking";

describe("inferType", () => {
  it("uses the type the booking page declares", () => {
    expect(inferType({ metadata: { interviewType: "final" }, title: "Quick chat" })).toBe("final");
  });

  it("ignores a declared type Harly does not know", () => {
    expect(inferType({ metadata: { interviewType: "weird" }, title: "Technical interview" })).toBe("technical");
  });

  it.each([
    ["Culture fit with the team", "culture_fit"],
    ["Technical deep dive", "technical"],
    ["On-site visit", "onsite"],
    ["Final round", "final"],
    ["Intro call", "screening"],
    ["Benefits discussion", "screening"],
  ])("reads %s as %s", (title, expected) => {
    expect(inferType({ title })).toBe(expected);
  });
});

describe("inferMode", () => {
  it("maps Cal.com locations", () => {
    expect(inferMode(null)).toBe("video");
    expect(inferMode("Phone call")).toBe("phone");
    expect(inferMode("In person at our office")).toBe("onsite");
    expect(inferMode("https://meet.example.com/abc")).toBe("video");
  });
});
