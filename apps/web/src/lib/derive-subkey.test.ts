import { describe, expect, it } from "vitest";

import { deriveSubkey } from "./derive-subkey";

describe("deriveSubkey", () => {
  it("is deterministic and purpose-separated", () => {
    const master = "master-key-material";
    expect(deriveSubkey(master, "a")).toBe(deriveSubkey(master, "a"));
    expect(deriveSubkey(master, "a")).not.toBe(deriveSubkey(master, "b"));
    expect(deriveSubkey(master, "a")).not.toBe(master);
    expect(deriveSubkey("other", "a")).not.toBe(deriveSubkey(master, "a"));
  });
});
