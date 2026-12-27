import { describe, expect, it } from "vitest";

import { builtInEmail, inherited, offeredModes, withChoice } from "./preference-view";

describe("preference view", () => {
  it("says where the inherited value comes from", () => {
    expect(inherited("new_applications", {})).toEqual({
      inApp: { value: true, source: "builtIn" },
      email: { value: "now", source: "builtIn" },
    });
    expect(inherited("new_applications", { new_applications: { email: "off" } }).email).toEqual({
      value: "off",
      source: "workspace",
    });
    // Reminders are emailed by default, updates are not.
    expect(builtInEmail("interviews")).toBe("varies");
  });

  it("offers batches and digests only once the job has run, keeping one already chosen", () => {
    const modes = ["now", "batch", "digest", "off"] as const;
    expect(offeredModes(modes, false, undefined)).toEqual(["now", "off"]);
    expect(offeredModes(modes, false, "digest")).toEqual(["now", "digest", "off"]);
    expect(offeredModes(modes, true, undefined)).toEqual([...modes]);
  });

  it("drops a category once nothing in it is chosen", () => {
    const chosen = withChoice({}, "mentions", "email", "now");
    expect(chosen).toEqual({ mentions: { email: "now" } });
    expect(withChoice(chosen, "mentions", "email", undefined)).toEqual({});
  });
});
