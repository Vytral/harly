import { describe, expect, it } from "vitest";

import { activeSectionAt } from "./active-section";

const heights = { details: 600, advanced: 500, review: 560 };

/** Sections stacked in a column of `clientHeight`, with an 80px bar below. */
function at(scrollTop: number, clientHeight = 660) {
  let offset = 0;
  const sections = Object.entries(heights).map(([key, height]) => {
    const top = offset - scrollTop;
    offset += height;
    return { key, top };
  });
  return activeSectionAt({ sections, scrollTop, clientHeight, scrollHeight: offset + 80 });
}

describe("activeSectionAt", () => {
  it("follows the section at the reading line", () => {
    expect(at(0)).toBe("details");
    expect(at(400)).toBe("details");
    expect(at(600)).toBe("advanced");
  });

  it("reaches the last step at the end, also when a tall window cannot scroll it up", () => {
    expect(at(1080)).toBe("review");
    // 1300px tall: the end leaves the last section far below the reading line.
    expect(at(440, 1300)).toBe("review");
  });

  it("starts on the first step when everything fits without scrolling", () => {
    expect(at(0, 2000)).toBe("details");
  });
});
