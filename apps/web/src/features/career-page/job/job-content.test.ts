import { describe, expect, it } from "vitest";

import { headingKey, sectionsNotInDescription } from "./job-content";

describe("headingKey", () => {
  it("treats contractions, punctuation and synonyms as the same heading", () => {
    expect(headingKey("What you'll do")).toBe(headingKey("What you will do"));
    expect(headingKey("What we’re looking for:")).toBe(headingKey("Requirements"));
    expect(headingKey("What we offer")).toBe(headingKey("Benefits"));
    expect(headingKey("Our stack")).toBe("our stack");
  });
});

describe("sectionsNotInDescription", () => {
  const sections = [
    { id: "a", title: "What you'll do" },
    { id: "b", title: "Requirements" },
    { id: "c", title: "Benefits" },
    { id: "d", title: "Our stack" },
  ];

  it("drops sections the description already covers", () => {
    const description =
      "<p>Intro</p><h3>What you will do</h3><ul><li>Ship</li></ul><p><strong>What we are looking for</strong></p><ul><li>SEO</li></ul>";
    expect(sectionsNotInDescription(description, sections).map((s) => s.id)).toEqual(["c", "d"]);
  });

  it("keeps every section when the description has no headings", () => {
    expect(sectionsNotInDescription("<p>Just a paragraph.</p>", sections)).toHaveLength(4);
    expect(sectionsNotInDescription("Plain text", sections)).toHaveLength(4);
  });
});
