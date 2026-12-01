import { describe, expect, it } from "vitest";

import {
  boardBasePath,
  careerSiteForPath,
  publicApplyPath,
  publicBoardLinks,
  publicBoardPath,
  publicJobPath,
  publicLegalPath,
  rootBoardRedirectPath,
  staffBoardPreviewHref,
  toQueryString,
} from "./public-board-urls";

describe("public board URLs", () => {
  it("serves the root workspace at the site root and every other workspace under /board", () => {
    expect(boardBasePath("acme", "acme")).toBe("");
    expect(boardBasePath("beta", "acme")).toBe("/board/beta");
    // No root workspace resolved (empty install): never claim the root.
    expect(boardBasePath("acme", null)).toBe("/board/acme");
  });

  it("builds board, job, apply and legal paths from a base", () => {
    expect(publicBoardPath("")).toBe("/");
    expect(publicBoardPath("/board/beta")).toBe("/board/beta");
    expect(publicJobPath("", "engineer")).toBe("/jobs/engineer");
    expect(publicJobPath("/board/beta", "engineer")).toBe("/board/beta/jobs/engineer");
    expect(publicApplyPath("", "engineer")).toBe("/apply/engineer");
    expect(publicApplyPath("/board/beta", "engineer")).toBe("/board/beta/apply/engineer");
    expect(publicLegalPath("")).toBe("/legal");
  });

  it("builds absolute canonical URLs on the public origin", () => {
    const root = publicBoardLinks("", "https://careers.example.com/");
    expect(root.boardUrl).toBe("https://careers.example.com/");
    expect(root.jobUrl("engineer")).toBe("https://careers.example.com/jobs/engineer");
    expect(root.applyUrl("engineer")).toBe("https://careers.example.com/apply/engineer");

    const other = publicBoardLinks("/board/beta", "https://careers.example.com");
    expect(other.boardUrl).toBe("https://careers.example.com/board/beta");
    expect(other.jobUrl("engineer")).toBe("https://careers.example.com/board/beta/jobs/engineer");
  });

  it("maps a /board/<root-slug> path to the same page at the root, keeping the query", () => {
    expect(rootBoardRedirectPath([])).toBe("/");
    expect(rootBoardRedirectPath(["jobs", "engineer"])).toBe("/jobs/engineer");
    expect(rootBoardRedirectPath(["apply", "engineer"], { utm_source: "newsletter" })).toBe(
      "/apply/engineer?utm_source=newsletter",
    );
    expect(rootBoardRedirectPath(["legal", "privacy"], { preview: "1", tag: ["a", "b"] })).toBe(
      "/legal/privacy?preview=1&tag=a&tag=b",
    );
    // Decoded segments are re-encoded, so nothing can break out of the path.
    expect(rootBoardRedirectPath(["jobs", "a b?c"])).toBe("/jobs/a%20b%3Fc");
  });

  it("serializes page search params, skipping undefined values", () => {
    expect(toQueryString(undefined)).toBe("");
    expect(toQueryString({ a: undefined })).toBe("");
    expect(toQueryString({ q: "x y" })).toBe("?q=x+y");
  });

  it("adds the preview flag only to the root board link staff open from the app", () => {
    expect(staffBoardPreviewHref("")).toBe("/?preview=1");
    expect(staffBoardPreviewHref("/board/beta")).toBe("/board/beta");
  });

  it("tells which career site a request path belongs to", () => {
    for (const path of ["/", "/jobs/engineer", "/apply/engineer", "/legal", "/legal/privacy-policy"]) {
      expect(careerSiteForPath(path), path).toEqual({ kind: "root" });
    }
    expect(careerSiteForPath("/board/beta")).toEqual({ kind: "board", workspaceSlug: "beta" });
    expect(careerSiteForPath("/board/beta/apply/engineer")).toEqual({ kind: "board", workspaceSlug: "beta" });
    for (const path of [null, "", "/login", "/portal/login", "/dashboard", "/api/public/v1/jobs", "/jobsboard", "/board", "/board/"]) {
      expect(careerSiteForPath(path), String(path)).toBeNull();
    }
  });
});
