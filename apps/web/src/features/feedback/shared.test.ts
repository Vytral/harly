import { describe, expect, it } from "vitest";

import { feedbackViews, parseFeedbackFilter } from "./shared";

describe("feedback views", () => {
  it("opens each view only with its permission, and none without seeing candidates", () => {
    expect(feedbackViews(["candidates:view", "interviews:feedback"])).toEqual(["owed"]);
    expect(feedbackViews(["candidates:view", "collab:write", "interviews:manage"])).toEqual(["asked", "all"]);
    expect(feedbackViews(["interviews:feedback", "collab:write", "interviews:manage"])).toEqual([]);
  });

  it("falls back to an allowed view and drops values it cannot use", () => {
    expect(parseFeedbackFilter({ view: "all", due: "soon", job: "x", reviewer: "u" }, ["owed"])).toEqual({
      view: "owed",
      overdue: false,
      jobId: null,
      reviewerId: null,
    });
  });
});
