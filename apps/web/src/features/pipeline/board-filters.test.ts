import { describe, expect, it } from "vitest";

import { boardFilterParams, matchesOwnership, parseBoardFilters } from "./board-filters";

describe("board filters in the URL", () => {
  it("reads query, status and hide-empty", () => {
    const filters = parseBoardFilters(new URLSearchParams("q=ada+lovelace&status=rejected&hideEmpty=1"));
    expect(filters).toEqual({
      query: "ada lovelace",
      status: "rejected",
      hideEmptyColumns: true,
      mine: false,
      overSla: false,
    });
  });

  it("falls back to defaults for missing or unknown values", () => {
    expect(parseBoardFilters(new URLSearchParams("status=banana&hideEmpty=yes"))).toEqual({
      query: "",
      status: "all",
      hideEmptyColumns: false,
      mine: false,
      overSla: false,
    });
  });

  it("writes only non-default values, and round-trips", () => {
    expect(boardFilterParams({ query: "  ", status: "all", hideEmptyColumns: false, mine: false, overSla: false })).toEqual({
      q: null,
      status: null,
      hideEmpty: null,
      mine: null,
      stalled: null,
    });
    const written = boardFilterParams({ query: "ada", status: "hired", hideEmptyColumns: true, mine: true, overSla: true });
    const params = new URLSearchParams(
      Object.entries(written).flatMap(([key, value]) => (value ? [[key, value]] : [])),
    );
    expect(parseBoardFilters(params)).toEqual({
      query: "ada",
      status: "hired",
      hideEmptyColumns: true,
      mine: true,
      overSla: true,
    });
  });
});

describe("ownership and SLA filters", () => {
  const now = new Date("2026-06-30T12:00:00Z");
  const base = {
    ownerId: "user-1",
    status: "active" as const,
    lastStageMovedAt: "2026-06-10T12:00:00Z",
    createdAt: "2026-06-01T12:00:00Z",
    slaDays: 14,
  };

  it("keeps everything when no filter is on", () => {
    expect(matchesOwnership(base, { mine: false, overSla: false }, "user-2", { now })).toBe(true);
  });

  it("'My candidates' keeps only the viewer's applications", () => {
    expect(matchesOwnership(base, { mine: true, overSla: false }, "user-1", { now })).toBe(true);
    expect(matchesOwnership(base, { mine: true, overSla: false }, "user-2", { now })).toBe(false);
    expect(matchesOwnership({ ...base, ownerId: null }, { mine: true, overSla: false }, "user-1", { now })).toBe(false);
  });

  it("'My candidates' also holds unowned applications of a job the viewer is hired onto", () => {
    const unowned = { ...base, ownerId: null };
    expect(matchesOwnership(unowned, { mine: true, overSla: false }, "user-1", { now, onHiringTeam: true })).toBe(true);
    expect(matchesOwnership(unowned, { mine: true, overSla: false }, "user-1", { now, onHiringTeam: false })).toBe(false);
    expect(
      matchesOwnership({ ...base, ownerId: "user-9" }, { mine: true, overSla: false }, "user-1", { now, onHiringTeam: true }),
    ).toBe(false);
  });

  it("'No movement' counts from the last stage move against the stage SLA", () => {
    expect(matchesOwnership(base, { mine: false, overSla: true }, "user-1", { now })).toBe(true);
    expect(matchesOwnership({ ...base, slaDays: 30 }, { mine: false, overSla: true }, "user-1", { now })).toBe(false);
    expect(matchesOwnership({ ...base, lastStageMovedAt: null }, { mine: false, overSla: true }, "user-1", { now })).toBe(true);
    expect(matchesOwnership({ ...base, status: "hired" }, { mine: false, overSla: true }, "user-1", { now })).toBe(false);
  });
});
