import { afterEach, describe, expect, it, vi } from "vitest";

const jobs = vi.hoisted(() => ({
  claim: vi.fn(),
  release: vi.fn(),
  completed: vi.fn(),
  erase: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/features/candidates/deletion-jobs", () => ({
  claimDueCandidateDeletionJobs: jobs.claim,
  releaseCandidateDeletionJobs: jobs.release,
  markCandidateDeletionCompleted: jobs.completed,
  markCandidateDeletionBlocked: vi.fn(),
  markCandidateDeletionFailed: vi.fn(),
}));
vi.mock("@/features/candidates/data", () => ({ permanentlyDeleteCandidate: jobs.erase }));
vi.mock("@/features/comms/log-backfill", () => ({ linkOutboxBacklog: async () => 0 }));
vi.mock("@/features/filters/backfill", () => ({ backfillCandidateActivity: async () => 0 }));
vi.mock("@/server/cron-auth", () => ({ authorizeCron: async () => ({ ok: true, release: async () => {} }) }));
vi.mock("@/server/cron-runs", () => ({ startCronRun: () => ({ finish: async () => {} }) }));

import { POST } from "./route";

describe("the deletion run against a slow storage", () => {
  afterEach(() => vi.useRealTimers());

  it("starts no more jobs once its time is up, and hands the rest back", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    jobs.claim.mockResolvedValue(
      ["a", "b", "c"].map((id) => ({ id, candidateId: `candidate-${id}`, workspaceId: "w", requestedBy: null })),
    );
    jobs.erase.mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 61_000);
      return { ok: true, stats: {} };
    });

    const response = await POST({} as never);

    expect(await response.json()).toMatchObject({ claimed: 3, succeeded: 1, deferred: 2 });
    expect(jobs.erase).toHaveBeenCalledTimes(1);
    expect(jobs.release).toHaveBeenCalledWith(["b", "c"], expect.stringContaining("candidate-deletions:"));
  });
});
