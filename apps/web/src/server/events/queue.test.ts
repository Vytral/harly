import { describe, expect, it, vi } from "vitest";

import { failureNote } from "./queue";

vi.mock("server-only", () => ({}));

describe("failureNote", () => {
  const now = new Date("2026-01-01T00:00:00.000Z");
  it.each([
    [1, "2026-01-01T00:01:00.000Z"],
    [2, "2026-01-01T00:02:00.000Z"],
    [4, "2026-01-01T00:08:00.000Z"],
    [7, "2026-01-01T01:00:00.000Z"],
    [50_000, "2026-01-01T01:00:00.000Z"],
  ])("waits longer after failure %i, up to an hour", (attempts, at) => {
    expect(failureNote("Failed", attempts, now)).toBe(`Failed; retry after ${at}`);
  });
});
