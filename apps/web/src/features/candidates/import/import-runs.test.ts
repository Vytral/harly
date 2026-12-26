import { describe, expect, it, vi } from "vitest";

import { createImportRuns } from "./import-runs";

function deferred() {
  let resolve!: (value: string) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<string>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup() {
  const setRunning = vi.fn();
  const handlers = { onResult: vi.fn(), onError: vi.fn() };
  return { runs: createImportRuns(setRunning), setRunning, handlers };
}

describe("createImportRuns", () => {
  it("is running until the response arrives", async () => {
    const { runs, setRunning, handlers } = setup();
    const request = deferred();

    const run = runs.start(() => request.promise, handlers);
    expect(setRunning.mock.calls).toEqual([[true]]);

    request.resolve("done");
    await run;
    expect(setRunning).toHaveBeenLastCalledWith(false);
    expect(handlers.onResult).toHaveBeenCalledWith("done");
  });

  it.each(["resolves", "rejects"])("ignores a cancelled run that %s", async (outcome) => {
    const { runs, setRunning, handlers } = setup();
    const request = deferred();
    const run = runs.start(() => request.promise, handlers);

    runs.cancel();
    expect(setRunning).toHaveBeenLastCalledWith(false);
    if (outcome === "resolves") request.resolve("late");
    else request.reject(new Error("late"));
    await run;

    expect(handlers.onResult).not.toHaveBeenCalled();
    expect(handlers.onError).not.toHaveBeenCalled();
  });

  it("ignores a superseded run that finishes after the newer one started", async () => {
    const { runs, setRunning, handlers } = setup();
    const first = deferred();
    const second = deferred();
    const firstRun = runs.start(() => first.promise, handlers);
    const secondRun = runs.start(() => second.promise, handlers);

    first.resolve("first");
    await firstRun;
    expect(handlers.onResult).not.toHaveBeenCalled();
    expect(setRunning).toHaveBeenLastCalledWith(true);

    second.resolve("second");
    await secondRun;
    expect(handlers.onResult.mock.calls).toEqual([["second"]]);
    expect(setRunning).toHaveBeenLastCalledWith(false);
  });

  it("reports a request that fails and stops running", async () => {
    const { runs, setRunning, handlers } = setup();
    const error = new Error("offline");

    await runs.start(() => Promise.reject(error), handlers);

    expect(handlers.onError).toHaveBeenCalledWith(error);
    expect(setRunning).toHaveBeenLastCalledWith(false);
  });
});
