import { beforeEach, describe, expect, it, vi } from "vitest";

const remove = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/storage", () => ({ storage: { delete: remove } }));

import { eraseStoredFiles } from "./storage-erase";

const keys = Array.from({ length: 100 }, (_, index) => `file-${index}`);

describe("erasing many stored files", () => {
  beforeEach(() => remove.mockReset().mockResolvedValue(undefined));

  it("erases them all, a few at a time", async () => {
    let running = 0;
    let most = 0;
    remove.mockImplementation(async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
    });
    expect(await eraseStoredFiles(keys)).toBe(true);
    expect(remove).toHaveBeenCalledTimes(100);
    expect(most).toBe(20);
  });

  it("stops starting work when the time for the whole person is up", async () => {
    remove.mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 60)));
    expect(await eraseStoredFiles(keys, 100)).toBe(false);
    expect(remove.mock.calls.length).toBeLessThan(100);
  });

  it("reports a file that could not be erased, after trying the rest", async () => {
    remove.mockImplementation(async (key: string) => {
      if (key === "file-3") throw new Error("refused");
    });
    expect(await eraseStoredFiles(keys)).toBe(false);
    expect(remove).toHaveBeenCalledTimes(100);
  });
});
