import { describe, expect, it } from "vitest";

import { MIN_GROUP, suppressPartition, suppressedShare } from "./suppress";

describe("small groups in the evaluation report", () => {
  it("never lets a hidden cell be worked out from the total", () => {
    // One small cell would be the total minus the others: a second one goes too.
    expect(suppressPartition([20, 3, 8, 0])).toEqual([20, null, null, 0]);
    // Ones and fours are forced by their sum, so more is hidden.
    expect(suppressPartition([4, 4, 30, 40])).toEqual([null, null, null, 40]);
    expect(suppressPartition([1, 1, 1, 1, 1, 9])).toEqual([null, null, null, null, null, null]);
    expect(suppressPartition([6, 0, 7])).toEqual([6, 0, 7]);
  });

  it("holds for every small distribution", () => {
    for (let a = 0; a < 9; a++) for (let b = 0; b < 9; b++) for (let c = 0; c < 9; c++) {
      const counts = [a, b, c];
      const shown = suppressPartition(counts);
      shown.forEach((value, index) => {
        if (value !== null) expect(value === 0 || value >= MIN_GROUP).toBe(true);
        if (value !== null) expect(value).toBe(counts[index]);
      });
      const hidden = shown.filter((value) => value === null).length;
      if (a + b + c >= MIN_GROUP && counts.filter(Boolean).length > 1) expect(hidden).not.toBe(1);
    }
  });

  it("shows a share only when both sides are nobody or a group", () => {
    expect(suppressedShare(2, 30)).toBeNull();
    expect(suppressedShare(30, 4)).toBeNull();
    expect(suppressedShare(3, 1)).toBeNull();
    expect(suppressedShare(5, 15)).toBe(25);
    expect(suppressedShare(0, 8)).toBe(0);
    // Many answers about few people are still about few people.
    expect(suppressedShare(40, 40, { yes: 3, no: 30 })).toBeNull();
  });
});
