import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requestCandidateAction, takeRequest } from "./candidate-actions";

describe("an action chosen on a search result", () => {
  const ask = (applicationId?: string) =>
    requestCandidateAction({ candidateId: "b", applicationId, id: "email", onUnavailable: () => {} });

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("is handed once, to that candidate's page only", () => {
    ask();
    expect(takeRequest("/dashboard/candidates/a", null)).toBeNull();
    expect(takeRequest("/dashboard/candidates/b", null)?.id).toBe("email");
    expect(takeRequest("/dashboard/candidates/b", null)).toBeNull();
  });

  it("waits for the application it was chosen on", () => {
    ask("second");
    expect(takeRequest("/dashboard/candidates/b", "first")).toBeNull();
    expect(takeRequest("/dashboard/candidates/b", "second")?.id).toBe("email");
  });

  it("expires when the page does not arrive", () => {
    ask();
    vi.advanceTimersByTime(25_000);
    expect(takeRequest("/dashboard/candidates/b", null)).toBeNull();
  });
});
