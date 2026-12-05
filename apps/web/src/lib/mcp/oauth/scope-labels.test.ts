import { describe, expect, it } from "vitest";

import { needsUnverifiedWriteWarning } from "./scope-labels";

describe("needsUnverifiedWriteWarning", () => {
  it("warns for an unknown client asking for any write scope", () => {
    expect(needsUnverifiedWriteWarning(false, ["candidates:read", "jobs:write"])).toBe(true);
  });
  it("does not warn for read-only requests or known vendors", () => {
    expect(needsUnverifiedWriteWarning(false, ["candidates:read", "reports:read"])).toBe(false);
    expect(needsUnverifiedWriteWarning(true, ["candidates:write"])).toBe(false);
  });
});
