import { describe, expect, it } from "vitest";

import {
  focusFirst,
  pickFocusedApplication,
  withFocusParam,
} from "./application-focus";

const applications = [
  { id: "rejected-new", status: "rejected" as const, appliedAt: "2026-03-01T00:00:00Z" },
  { id: "active-old", status: "active" as const, appliedAt: "2026-01-01T00:00:00Z" },
  { id: "active-new", status: "active" as const, appliedAt: "2026-02-01T00:00:00Z" },
  { id: "hired-old", status: "hired" as const, appliedAt: "2025-01-01T00:00:00Z" },
];

describe("pickFocusedApplication", () => {
  it("prefers the most recent active application over a newer finished one", () => {
    expect(pickFocusedApplication(applications)?.id).toBe("active-new");
  });

  it("falls back to the most recent application when none is active", () => {
    expect(pickFocusedApplication([applications[0], applications[3]])?.id).toBe("rejected-new");
  });

  it("honours the first requested id that exists, in order", () => {
    expect(pickFocusedApplication(applications, ["missing", "hired-old", "active-new"])?.id).toBe(
      "hired-old",
    );
    expect(pickFocusedApplication(applications, [null, undefined])?.id).toBe("active-new");
  });

  it("returns null without applications", () => {
    expect(pickFocusedApplication([])).toBeNull();
  });
});

describe("focusFirst", () => {
  it("moves the focused item to the front and keeps the rest in order", () => {
    expect(focusFirst(applications, "active-old", (item) => item.id).map((item) => item.id)).toEqual([
      "active-old",
      "rejected-new",
      "active-new",
      "hired-old",
    ]);
  });

  it("leaves the order alone for an unknown focus", () => {
    expect(focusFirst(applications, "nope", (item) => item.id).map((item) => item.id)).toEqual(
      applications.map((item) => item.id),
    );
  });
});

describe("withFocusParam", () => {
  it("sets the focus and keeps the other params", () => {
    expect(withFocusParam("?from=review&x=1", "abc")).toBe("?from=review&x=1&application=abc");
  });

  it("replaces an existing focus and clears it", () => {
    expect(withFocusParam("?application=old", "new")).toBe("?application=new");
    expect(withFocusParam("?application=old", null)).toBe("");
  });
});
