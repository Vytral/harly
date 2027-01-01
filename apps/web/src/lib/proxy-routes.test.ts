import { readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { isNoindexPath, PUBLIC_PATHS, matchesPathPrefix, requiresSession, isTokenLinkPath } from "./proxy-routes";

/**
 * Walks `src/app` so the proxy's path lists cannot drift from the real routes:
 * every staff page must require a session and carry noindex, every sign-in
 * page must be noindex but reachable, and the career site must stay public
 * and indexable. A new top-level route folder fails until it is classified.
 */

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, "..", "app");

const ROUTE_FILES = new Set(["page.tsx", "route.ts"]);
const METADATA_ROUTES: Record<string, string> = { "robots.ts": "/robots.txt", "sitemap.ts": "/sitemap.xml" };

type AppRoute = { file: string; url: string; segments: string[] };

function walk(dir: string): AppRoute[] {
  const found: AppRoute[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith("_")) continue; // private folders are not routes
      found.push(...walk(full));
      continue;
    }
    const segments = relative(appDir, dir).split(sep).filter(Boolean);
    if (ROUTE_FILES.has(entry.name)) {
      const urlSegments = segments
        .filter((segment) => !/^\(.*\)$/.test(segment))
        .map((segment) => (segment.startsWith("[") ? "sample" : segment));
      found.push({ file: relative(appDir, full), url: `/${urlSegments.join("/")}`, segments });
    } else if (segments.length === 0 && METADATA_ROUTES[entry.name]) {
      found.push({ file: entry.name, url: METADATA_ROUTES[entry.name], segments });
    }
  }
  return found;
}

const routes = walk(appDir);

/** Top-level app folders (route groups included) and what they are. */
const TOP_LEVEL: Record<string, "staff" | "auth" | "public" | "api"> = {
  "(dashboard)": "staff",
  "(fullscreen)": "staff",
  "(onboarding)": "staff",
  admin: "staff",
  "change-password": "staff",
  "no-workspace": "staff",
  "(auth)": "auth",
  "(portal)": "auth",
  invite: "auth",
  join: "auth",
  oauth: "auth",
  "setup-2fa": "auth",
  sign: "auth",
  schedule: "auth",
  "(public)": "public",
  embed: "public",
  docs: "public",
  ".well-known": "api",
  mcp: "api",
  api: "api",
  uploads: "api",
};

/** Pages inside `(public)` that are sign-in or private-link screens, not career pages. */
const PUBLIC_GROUP_AUTH = new Set(["setup", "enter", "c", "preview", "job-alerts"]);

function kindOf(route: AppRoute) {
  const top = route.segments[0];
  if (!top) return "public" as const; // metadata routes at the app root
  const kind = TOP_LEVEL[top];
  if (kind === "public" && top === "(public)" && PUBLIC_GROUP_AUTH.has(route.segments[1] ?? "")) {
    return "auth" as const;
  }
  return kind;
}

describe("proxy route coverage", () => {
  it("finds the app's routes", () => {
    expect(routes.length).toBeGreaterThan(50);
    expect(routes.map((route) => route.url)).toEqual(
      expect.arrayContaining(["/robots.txt", "/sitemap.xml", "/dashboard", "/login", "/"]),
    );
  });

  it("classifies every top-level app folder", () => {
    const unclassified = routes
      .map((route) => route.segments[0])
      .filter((top): top is string => Boolean(top) && !(top! in TOP_LEVEL));
    expect([...new Set(unclassified)]).toEqual([]);
  });

  it("sends anonymous visitors of every staff route to the login and keeps it out of search", () => {
    const staff = routes.filter((route) => kindOf(route) === "staff");
    expect(staff.length).toBeGreaterThan(20);
    const exposed = staff.filter((route) => !requiresSession(route.url) || !isNoindexPath(route.url));
    expect(exposed.map((route) => `${route.file} → ${route.url}`)).toEqual([]);
  });

  it("lets anonymous visitors reach sign-in pages, marked noindex", () => {
    const auth = routes.filter((route) => kindOf(route) === "auth");
    const wrong = auth.filter((route) => {
      // The candidate portal's signed-in pages check their own cookie first.
      if (route.url.startsWith("/portal/")) return !isNoindexPath(route.url);
      // Forced-password and setup screens are staff-only by design.
      return requiresSession(route.url) || !isNoindexPath(route.url);
    });
    expect(wrong.map((route) => `${route.file} → ${route.url}`)).toEqual([]);
  });

  it("keeps the career site, robots.txt and the sitemap public and indexable", () => {
    const career = routes.filter((route) => kindOf(route) === "public");
    const wrong = career.filter((route) => requiresSession(route.url) || isNoindexPath(route.url));
    expect(wrong.map((route) => `${route.file} → ${route.url}`)).toEqual([]);
  });

  it("never reaches an API route anonymously unless it is listed as public", () => {
    const api = routes.filter((route) => kindOf(route) === "api");
    const fallsThrough = api.filter(
      (route) =>
        !requiresSession(route.url) &&
        !PUBLIC_PATHS.some((path) => matchesPathPrefix(route.url, path)),
    );
    expect(fallsThrough.map((route) => route.file)).toEqual([]);
  });
});

describe("proxy path rules", () => {
  it("passes unknown and metadata paths through instead of redirecting to the login", () => {
    for (const path of ["/careers", "/robots.txt", "/sitemap.xml", "/manifest.webmanifest", "/openapi.json", "/jobs/old-link"]) {
      expect(requiresSession(path), path).toBe(false);
    }
  });

  it("keeps staff prefixes and private APIs behind the session", () => {
    for (const path of ["/dashboard", "/settings/members", "/people/x", "/account", "/onboarding", "/api/candidates", "/uploads/resumes/x.pdf"]) {
      expect(requiresSession(path), path).toBe(true);
    }
    // Prefixes match whole segments only.
    expect(requiresSession("/dashboards-are-public")).toBe(false);
  });

  it("marks sign-in and private paths noindex, never the career site", () => {
    for (const path of ["/login", "/signup", "/forgot-password", "/reset-password", "/setup", "/enter", "/invite/x", "/join/x", "/no-workspace", "/setup-2fa", "/change-password", "/oauth/consent", "/portal/login", "/sign/x"]) {
      expect(isNoindexPath(path), path).toBe(true);
    }
    for (const path of ["/", "/jobs/engineer", "/apply/engineer", "/board/beta", "/legal/privacy", "/robots.txt"]) {
      expect(isNoindexPath(path), path).toBe(false);
    }
  });
});

describe("isTokenLinkPath", () => {
  it.each(["/c/x", "/schedule/x", "/sign/x", "/job-alerts/x", "/preview/career/x", "/portal/email-change/x"])(
    "covers %s, so its address is never sent on or cached",
    (path) => expect(isTokenLinkPath(path)).toBe(true),
  );

  it.each(["/careers", "/login", "/signup", "/portal", "/dashboard"])("leaves %s alone", (path) =>
    expect(isTokenLinkPath(path)).toBe(false),
  );
});
