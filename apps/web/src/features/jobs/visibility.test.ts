import { describe, expect, it } from "vitest";

import { isJobOpenForApplications } from "./visibility";

describe("isJobOpenForApplications", () => {
  const publicOpen = {
    status: "open",
    visibility: "public",
    publishedAt: null,
    validThrough: null,
  };

  it("keeps internal jobs usable by authenticated hiring flows", () => {
    expect(
      isJobOpenForApplications({ ...publicOpen, visibility: "internal" }),
    ).toBe(true);
  });

  it("rejects internal jobs on candidate self-serve submission paths", () => {
    expect(
      isJobOpenForApplications(
        { ...publicOpen, visibility: "internal" },
        new Date(),
        true,
      ),
    ).toBe(false);
  });

  it("allows public jobs on candidate self-serve submission paths", () => {
    expect(isJobOpenForApplications(publicOpen, new Date(), true)).toBe(true);
  });
});
