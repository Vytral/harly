import { describe, expect, it } from "vitest";

import { mergeRows } from "./merge-rows";

const row = (id: string, v = 1) => ({ id, v });

describe("load more", () => {
  it("never shows anyone twice, refreshes shown rows and puts newly moved ones on top", () => {
    const merged = mergeRows(
      [row("a"), row("b")],
      [row("z"), row("b", 2)],
      [row("b", 2), row("c"), row("z")],
    );
    expect(merged).toEqual([row("z"), row("a"), row("b", 2), row("c")]);
  });
});
