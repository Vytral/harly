import { describe, expect, it } from "vitest";

import { isProfileTab, PROFILE_TABS } from "./profile-tab";

describe("isProfileTab", () => {
  it("accepts every profile tab and nothing else", () => {
    for (const tab of PROFILE_TABS) expect(isProfileTab(tab)).toBe(true);
    expect(isProfileTab("billing")).toBe(false);
    expect(isProfileTab(null)).toBe(false);
    expect(isProfileTab(undefined)).toBe(false);
  });
});
