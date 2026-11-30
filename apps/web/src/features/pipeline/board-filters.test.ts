import { describe, expect, it } from "vitest";

import { boardFilterParams, parseBoardFilters } from "./board-filters";

describe("board filters in the URL", () => {
  it("reads query, status and hide-empty", () => {
    const filters = parseBoardFilters(new URLSearchParams("q=ada+lovelace&status=rejected&hideEmpty=1"));
    expect(filters).toEqual({ query: "ada lovelace", status: "rejected", hideEmptyColumns: true });
  });

  it("falls back to defaults for missing or unknown values", () => {
    expect(parseBoardFilters(new URLSearchParams("status=banana&hideEmpty=yes"))).toEqual({
      query: "",
      status: "all",
      hideEmptyColumns: false,
    });
  });

  it("writes only non-default values, and round-trips", () => {
    expect(boardFilterParams({ query: "  ", status: "all", hideEmptyColumns: false })).toEqual({
      q: null,
      status: null,
      hideEmpty: null,
    });
    const written = boardFilterParams({ query: "ada", status: "hired", hideEmptyColumns: true });
    const params = new URLSearchParams(
      Object.entries(written).flatMap(([key, value]) => (value ? [[key, value]] : [])),
    );
    expect(parseBoardFilters(params)).toEqual({ query: "ada", status: "hired", hideEmptyColumns: true });
  });
});
