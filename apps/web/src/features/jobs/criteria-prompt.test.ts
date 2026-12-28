import { describe, expect, it } from "vitest";

import { shouldPromptForCriteria } from "./criteria-prompt";

const now = new Date("2026-06-20T12:00:00Z");
const fresh = { status: "open", publishedAt: new Date("2026-06-19T12:00:00Z"), hasCriteria: false, canEdit: true, now };

describe("the prompt to decide what will be scored", () => {
  it("asks after a job is published without criteria", () => {
    expect(shouldPromptForCriteria(fresh)).toBe(true);
  });

  it.each([
    ["a draft job", { status: "draft" }],
    ["criteria or a draft of them", { hasCriteria: true }],
    ["somebody who cannot edit the job", { canEdit: false }],
    ["a job published weeks ago", { publishedAt: new Date("2026-05-01T12:00:00Z") }],
    ["a job never published", { publishedAt: null }],
  ])("stays quiet for %s", (_name, change) => {
    expect(shouldPromptForCriteria({ ...fresh, ...change })).toBe(false);
  });
});
