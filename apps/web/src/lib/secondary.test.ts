import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { secondary } from "./secondary";

describe("secondary", () => {
  it("passes the answer on", async () => {
    await expect(secondary("count", Promise.resolve(3))).resolves.toBe(3);
  });

  it("answers null for a query that fails, instead of failing the page", async () => {
    await expect(secondary("count", Promise.reject(new Error("down")))).resolves.toBeNull();
  });

  it("stops waiting for a query that does not answer", async () => {
    await expect(secondary("count", new Promise<number>(() => {}), 5)).resolves.toBeNull();
  });
});
