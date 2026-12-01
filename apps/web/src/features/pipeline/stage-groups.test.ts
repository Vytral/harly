import { describe, expect, it } from "vitest";

import { countStageGroups, stageGroupOf } from "./stage-groups";

const stages = [
  { id: "applied", kind: "applied" as const, order: 0 },
  { id: "screen", kind: "screening" as const, order: 1 },
  { id: "panel", kind: "interview" as const, order: 2 },
  { id: "take-home", kind: "custom" as const, order: 3 },
  { id: "offer", kind: "offer" as const, order: 4 },
  { id: "refs", kind: "custom" as const, order: 5 },
  { id: "hired", kind: "hired" as const, order: 6 },
  { id: "rejected", kind: "rejected" as const, order: 7 },
];

const group = (currentStageId: string, status: "active" | "hired" | "rejected" | "withdrawn" = "active") =>
  stageGroupOf({ status, stages, currentStageId });

describe("stageGroupOf", () => {
  it("groups open stages by their kind", () => {
    expect(group("applied")).toBe("review");
    expect(group("screen")).toBe("review");
    expect(group("panel")).toBe("interview");
    expect(group("offer")).toBe("offer");
  });

  it("counts a custom stage with the stage before it", () => {
    expect(group("take-home")).toBe("interview");
    expect(group("refs")).toBe("offer");
  });

  it("follows the application status once it is closed", () => {
    expect(group("hired", "hired")).toBe("hired");
    expect(group("rejected", "rejected")).toBe("closed");
    expect(group("screen", "withdrawn")).toBe("closed");
  });
});

describe("countStageGroups", () => {
  it("counts every group, zero included", () => {
    expect(countStageGroups(["review", "review", "offer"])).toEqual({
      review: 2,
      interview: 0,
      offer: 1,
      hired: 0,
      closed: 0,
    });
  });
});
