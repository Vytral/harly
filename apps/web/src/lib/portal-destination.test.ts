import { describe, expect, it } from "vitest";

import {
  portalDestination,
  safePortalDestination,
  withPortalDestination,
} from "./portal-destination";

describe("portal sign-in destination", () => {
  it.each([
    "/portal",
    "/portal/dashboard",
    "/portal/applications/app_123",
    "/portal/applications/app_123?signed=pending",
    "/portal/applications/app_123#documents",
    "/portal/profile?setup=password",
    "/portal/jobs/job-1",
    "/portal/loginhistory",
  ])("accepts %s", (path) => {
    expect(portalDestination(path)).toBe(path);
  });

  it.each([
    ["absolute", "https://evil.example/portal/dashboard"],
    ["javascript scheme", "javascript:alert(1)"],
    ["protocol relative", "//evil.example/portal"],
    ["backslash host", "/\\evil.example"],
    ["backslash", "/portal\\..\\..\\login"],
    ["no leading slash", "portal/dashboard"],
    ["outside the portal", "/dashboard"],
    ["portal as a prefix only", "/portalevil"],
    ["API route", "/api/portal/auth/magic?token=x"],
    ["login loop", "/portal/login"],
    ["login loop with query", "/portal/login?next=/portal/dashboard"],
    ["login loop with slash", "/portal/login/"],
    ["magic loop", "/portal/magic?token=x"],
    ["logout", "/portal/logout"],
    ["dot segment", "/portal/../settings"],
    ["trailing dot segment", "/portal/jobs/.."],
    ["single dot segment", "/portal/./login"],
    ["encoded dots", "/portal/%2e%2e/settings"],
    ["mixed encoded dots", "/portal/.%2E/settings"],
    ["encoded slash", "/portal/..%2fsettings"],
    ["encoded backslash", "/portal/%5cevil.example"],
    ["double encoding", "/portal/%252e%252e/settings"],
    ["encoded login", "/portal/%6cogin"],
    ["encoded slash in query", "/portal/dashboard?r=%2F%2Fevil.example"],
    ["empty segment", "/portal//evil.example"],
    ["tab", "/\t/evil.example"],
    ["newline", "/portal/dashboard\nSet-Cookie: a=b"],
    ["null byte", "/portal/\u0000"],
    ["encoded newline", "/portal/dashboard?x=%0d%0a"],
    ["space", " /portal/dashboard"],
    ["non-ASCII slash", "/portal/\uff0f..\uff0flogin"],
    ["very long", `/portal/${"a".repeat(600)}`],
    ["empty", ""],
  ])("rejects %s", (_label, path) => {
    expect(portalDestination(path)).toBeNull();
    expect(safePortalDestination(path)).toBe("/portal/dashboard");
  });

  it("rejects values that are not strings", () => {
    for (const value of [null, undefined, 3, {}, ["/portal/jobs"]]) {
      expect(portalDestination(value)).toBeNull();
    }
  });

  it("appends only a valid destination other than the home page", () => {
    expect(withPortalDestination("/portal/login", "/portal/jobs")).toBe(
      "/portal/login?next=%2Fportal%2Fjobs",
    );
    expect(withPortalDestination("/portal/magic?token=t", "/portal/jobs")).toBe(
      "/portal/magic?token=t&next=%2Fportal%2Fjobs",
    );
    for (const next of [undefined, "//evil.example", "/portal/dashboard", "/portal"]) {
      expect(withPortalDestination("/portal/login", next)).toBe("/portal/login");
    }
  });
});
