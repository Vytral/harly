import { describe, expect, it } from "vitest";

import { isNavActive, primaryNav, resolvePrimaryNav } from "./nav-items";

const ALL = [
  "jobs:view",
  "candidates:view",
  "offers:manage",
  "tasks:read",
  "interviews:manage",
] as never[];

function group(key: string) {
  return primaryNav.find((item) => item.messageKey === key)!;
}

describe("primary navigation", () => {
  it("puts offers in Hiring between the pipeline and the inbox", () => {
    expect(group("hiring").children!.map((item) => item.messageKey)).toEqual([
      "jobs",
      "pipeline",
      "offers",
      "inbox",
    ]);
  });

  it("reaches the review queue from Work", () => {
    const review = group("work").children!.find((item) => item.messageKey === "reviewQueue");
    expect(review?.href).toBe("/dashboard/candidates?queue=review");
    expect(review?.requiredPermission).toBe("candidates:view");
  });

  it("shows the offers entry to anyone holding one of the offers permissions, and hides it otherwise", () => {
    const labels = (permissions: never[]) =>
      resolvePrimaryNav(permissions)
        .find((entry) => entry.item.messageKey === "hiring")
        ?.children.map((item) => item.messageKey);
    expect(labels(ALL)).toContain("offers");
    expect(labels(["jobs:view", "offers:approve"] as never[])).toContain("offers");
    expect(labels(["jobs:view"] as never[])).not.toContain("offers");
  });
});

describe("isNavActive", () => {
  const params = (query: string) => new URLSearchParams(query);
  const candidates = group("people").children!.find((item) => item.messageKey === "candidates")!;
  const review = group("work").children!.find((item) => item.messageKey === "reviewQueue")!;

  it("tells the review queue apart from the candidate directory on the same page", () => {
    expect(isNavActive("/dashboard/candidates", candidates, params(""))).toBe(true);
    expect(isNavActive("/dashboard/candidates", review, params(""))).toBe(false);

    expect(isNavActive("/dashboard/candidates", review, params("queue=review"))).toBe(true);
    expect(isNavActive("/dashboard/candidates", candidates, params("queue=review"))).toBe(false);
  });

  it("keeps a candidate profile under People, and the group follows the active item", () => {
    expect(isNavActive("/dashboard/candidates/abc", candidates, params(""))).toBe(true);
    expect(isNavActive("/dashboard/candidates", group("people"), params(""))).toBe(true);
    expect(isNavActive("/dashboard/candidates", group("work"), params(""))).toBe(false);
    expect(isNavActive("/dashboard/candidates", group("work"), params("queue=review"))).toBe(true);
    expect(isNavActive("/dashboard/candidates", group("people"), params("queue=review"))).toBe(false);
  });

  it("treats a job's overview and editor as part of Jobs, and offers as its own item", () => {
    const hiring = group("hiring");
    const jobs = hiring.children!.find((item) => item.messageKey === "jobs")!;
    const offers = hiring.children!.find((item) => item.messageKey === "offers")!;
    expect(isNavActive("/dashboard/jobs/j1", jobs)).toBe(true);
    expect(isNavActive("/dashboard/jobs/j1/edit", jobs)).toBe(true);
    expect(isNavActive("/dashboard/offers", offers)).toBe(true);
    expect(isNavActive("/dashboard/offers", jobs)).toBe(false);
  });
});
