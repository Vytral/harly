import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// An anonymous visitor: no staff session cookie, no portal cookie.
vi.mock("@harly/auth/cookies", () => ({ getSessionCookie: () => null }));
vi.mock("@harly/auth", () => ({ auth: { api: { getSession: async () => null } } }));
vi.mock("@harly/db", () => ({}));

import { proxy } from "./proxy";

function get(path: string) {
  return proxy(new NextRequest(`https://careers.example.test${path}`));
}

function passesThrough(response: Response) {
  return response.headers.get("x-middleware-next") === "1";
}

describe("proxy for anonymous visitors", () => {
  beforeEach(() => {
    vi.stubEnv("HARLY_URL", "https://careers.example.test");
    vi.stubEnv("DEMO_MODE", "");
  });

  it("lets crawlers fetch robots.txt and the sitemap", async () => {
    for (const path of ["/robots.txt", "/sitemap.xml"]) {
      const response = await get(path);
      expect(passesThrough(response), path).toBe(true);
      expect(response.headers.get("x-robots-tag"), path).toBeNull();
    }
  });

  it("passes unknown public paths through to the page or its 404, not the staff login", async () => {
    for (const path of ["/careers", "/jobs/old-role", "/openapi.json"]) {
      const response = await get(path);
      expect(passesThrough(response), path).toBe(true);
      expect(response.headers.get("location"), path).toBeNull();
    }
  });

  it("still sends staff paths and private APIs to the login", async () => {
    for (const path of ["/dashboard", "/settings/members", "/people", "/account", "/onboarding", "/api/candidates"]) {
      const response = await get(path);
      expect(response.status, path).toBe(307);
      expect(response.headers.get("location"), path).toBe("https://careers.example.test/login");
    }
  });

  it("marks sign-in and staff responses noindex, including redirects", async () => {
    for (const path of ["/login", "/signup", "/forgot-password", "/setup", "/portal/login", "/dashboard"]) {
      const response = await get(path);
      expect(response.headers.get("x-robots-tag"), path).toBe("noindex, nofollow");
    }
    const board = await get("/");
    expect(board.headers.get("x-robots-tag")).toBeNull();
  });

  it("keeps the whole portal deep link when sending a signed-out candidate to sign in", async () => {
    const response = await get("/portal/applications/app1?signed=pending");
    expect(response.headers.get("location")).toBe(
      "https://careers.example.test/portal/login?next=%2Fportal%2Fapplications%2Fapp1%3Fsigned%3Dpending",
    );
  });

  it("serves token links to anyone, never indexed, cached or sent as a referrer", async () => {
    for (const path of ["/schedule/tok.en-1", "/c/tok-2", "/c/tok-2?lang=es", "/schedule", "/preview/career/abc.def-1", "/job-alerts/abc.def-1"]) {
      const response = await get(path);
      expect(passesThrough(response), path).toBe(true);
      expect(response.headers.get("x-robots-tag"), path).toBe("noindex, nofollow");
      expect(response.headers.get("referrer-policy"), path).toBe("no-referrer");
      expect(response.headers.get("cache-control"), path).toBe("no-store");
    }
  });

  it("leaves paths that only share the first letters alone", async () => {
    for (const path of ["/careers", "/schedules", "/changelog", "/jobs/c"]) {
      const response = await get(path);
      expect(response.headers.get("referrer-policy"), path).toBeNull();
      expect(response.headers.get("cache-control"), path).toBeNull();
      expect(response.headers.get("x-robots-tag"), path).toBeNull();
    }
  });

  it("asks a signed-out candidate to sign in before an interview page", async () => {
    const response = await get("/portal/interviews/int1");
    expect(response.headers.get("location")).toBe(
      "https://careers.example.test/portal/login?next=%2Fportal%2Finterviews%2Fint1",
    );
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });

  it("lets a candidate with a portal session reach it", async () => {
    const response = await proxy(
      new NextRequest("https://careers.example.test/portal/interviews/int1", {
        headers: { cookie: "harly_portal_session=abc" },
      }),
    );
    expect(passesThrough(response)).toBe(true);
  });
});
