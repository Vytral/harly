import { describe, expect, it, vi } from "vitest";

import { filterOptions, matchesFilters, onlyOffered } from "./matching";
import { createAlertToken, readAlertToken } from "./token";

vi.mock("server-only", () => ({}));

const job = { department: "Engineering", location: "Madrid" };

describe("job alert filters", () => {
  it("offers each value of the open jobs once", () => {
    expect(filterOptions([job, job, { department: null, location: " " }])).toEqual({
      departments: ["Engineering"],
      locations: ["Madrid"],
    });
  });

  it("keeps nothing a visitor made up", () => {
    const offered = { departments: ["Engineering"], locations: ["Madrid"] };
    expect(onlyOffered({ departments: ["Engineering", "<b>x</b>"], locations: "Madrid" }, offered)).toEqual({
      departments: ["Engineering"],
      locations: [],
    });
  });

  it("matches any value of a group and every group", () => {
    expect(matchesFilters(job, {})).toBe(true);
    expect(matchesFilters(job, { departments: ["sales", "engineering"], locations: ["Madrid"] })).toBe(true);
    expect(matchesFilters(job, { departments: ["Engineering"], locations: ["Porto"] })).toBe(false);
    expect(matchesFilters({ department: null, location: null }, { departments: ["Engineering"] })).toBe(false);
  });
});

describe("job alert token", () => {
  it("is read back only unaltered", () => {
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-test-secret-test-secret");
    const claim = { workspaceId: "ws-1", subscriptionId: "sub-1" };
    const token = createAlertToken(claim);
    expect(readAlertToken(token)).toEqual(claim);
    const [, signature] = token.split(".");
    const forged = Buffer.from(JSON.stringify(["ws-2", "sub-1"])).toString("base64url");
    for (const bad of [`${forged}.${signature}`, token.slice(0, -2), "", "a.b.c"]) expect(readAlertToken(bad)).toBeNull();
    vi.unstubAllEnvs();
  });
});
