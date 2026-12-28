import { describe, expect, it, vi, afterEach } from "vitest";

import { latestOnly, type WorkspaceSearchFn } from "./search-controller";
import { resultActionsFor, resultPath } from "./result-actions";
import { emptyWorkspaceSearchResults } from "./results";

describe("actions on a result", () => {
  it("offers only reading without any write permission", () => {
    expect(resultActionsFor(["candidates:view"])).toEqual(["open", "copyLink"]);
  });

  it("offers each action with the permission its server side asks for", () => {
    expect(resultActionsFor(["collab:write"])).toEqual(["open", "copyLink", "email", "note", "schedule"]);
    expect(resultActionsFor(["tasks:write"])).toContain("followUp");
    expect(resultActionsFor(["candidates:move"])).toContain("move");
    expect(resultActionsFor(["candidates:edit"])).toEqual(["open", "copyLink", "owner", "addToPool"]);
    expect(resultActionsFor(["candidates:edit", "jobs:view"])).toContain("assignJob");
  });

  it("opens an application row on that application", () => {
    expect(resultPath({ candidateId: "c", applicationId: null, name: "n" })).toBe("/dashboard/candidates/c");
    expect(resultPath({ candidateId: "c", applicationId: "a", name: "n" })).toBe(
      "/dashboard/candidates/c?application=a",
    );
  });
});

describe("latestOnly", () => {
  afterEach(() => vi.useRealTimers());
  const answer = { ok: true as const, results: emptyWorkspaceSearchResults() };

  it("sends the newest waiting query and never the superseded ones", async () => {
    const releases: Array<() => void> = [];
    const search = vi.fn<WorkspaceSearchFn>(
      () => new Promise<typeof answer>((resolve) => releases.push(() => resolve(answer))),
    );
    const gated = latestOnly(search);

    const first = gated("an");
    void gated("ana");
    const last = gated("anal");
    expect(search.mock.calls).toEqual([["an"]]);

    releases[0]!();
    await first;
    await Promise.resolve();
    expect(search.mock.calls).toEqual([["an"], ["anal"]]);
    releases[1]!();
    await expect(last).resolves.toBe(answer);
  });

  it("does not let a request that never answers hold the next one", async () => {
    vi.useFakeTimers();
    const search = vi.fn(() => new Promise<typeof answer>(() => {}));
    const gated = latestOnly(search, 1_000);
    void gated("an");
    void gated("ana");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(search).toHaveBeenCalledTimes(2);
  });
});
