import { describe, expect, it } from "vitest";

import { DRAFT_TEXT_FIELDS, type DraftTextField } from "./drafts/content";
import { hasSomethingToReview, reviewResume, stillEmpty } from "./resume-review";

const empty = Object.fromEntries(DRAFT_TEXT_FIELDS.map((f) => [f, ""])) as Record<DraftTextField, string>;

describe("reviewing what was read from a resume", () => {
  it("proposes only empty fields and names the typed ones it would have changed", () => {
    const review = reviewResume(
      { firstName: "Ada", lastName: "Byron", location: "London", phone: "+44 1", skills: ["Go"] },
      "ai",
      { ...empty, lastName: "Lovelace" },
      (field) => field !== "phone",
    );
    expect(review.proposals).toEqual([
      { field: "firstName", value: "Ada" },
      { field: "address", value: "London" },
    ]);
    expect(review.kept).toEqual(["lastName"]);
    expect(review.skills).toEqual(["Go"]);
    expect(review.readBy).toBe("ai");
  });

  it("stops proposing a field the person filled while the panel was open", () => {
    const review = reviewResume({ firstName: "Ada", lastName: "Byron" }, "ai", empty, () => true);
    const now = stillEmpty(review, { ...empty, lastName: "Lovelace" });
    expect(now.proposals).toEqual([{ field: "firstName", value: "Ada" }]);
    expect(now.kept).toEqual(["lastName"]);
  });

  it("has nothing to show when nothing new was read", () => {
    const review = reviewResume({ firstName: "Ada" }, "rules", { ...empty, firstName: "ada" }, () => true);
    expect(review.kept).toEqual([]);
    expect(hasSomethingToReview(review)).toBe(false);
  });
});
