import { describe, expect, it } from "vitest";

import { personProfileHref } from "./href";

describe("personProfileHref", () => {
  it("uses the username when the member has one", () => {
    expect(personProfileHref({ id: "user-1", username: "ada" })).toBe("/people/ada");
  });

  it("falls back to the user id so every member has a profile link", () => {
    expect(personProfileHref({ id: "seed-user-local", username: null })).toBe("/people/seed-user-local");
  });
});
