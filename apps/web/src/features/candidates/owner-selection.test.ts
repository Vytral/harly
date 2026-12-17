import { describe, expect, it } from "vitest";
import { canSaveOwnerChoice, initialOwnerChoice, NO_OWNER } from "./owner-selection";

describe("application owner selection", () => {
  const options = [{ userId: "owner-1" }];

  it("starts bulk assignment without a selected action", () => {
    expect(initialOwnerChoice(2, "owner-1")).toBe("");
    expect(initialOwnerChoice(1)).toBe("");
    expect(canSaveOwnerChoice(initialOwnerChoice(2), options)).toBe(false);
  });

  it("requires an explicit clear or an available owner after loading", () => {
    expect(canSaveOwnerChoice(NO_OWNER, null)).toBe(false);
    expect(canSaveOwnerChoice(NO_OWNER, options)).toBe(true);
    expect(canSaveOwnerChoice(initialOwnerChoice(1, "owner-1"), options)).toBe(true);
    expect(canSaveOwnerChoice("unavailable", options)).toBe(false);
  });
});
