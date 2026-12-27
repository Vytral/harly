import type { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const retention = vi.hoisted(() => ({
  findDueCandidatesForRetention: vi.fn(),
  findAnonymizedCandidatesToClean: vi.fn(),
  anonymizeCandidateForRetention: vi.fn(),
  cleanAnonymizedCandidate: vi.fn(),
}));
vi.mock("@/features/candidates/retention", () => retention);
vi.mock("@/features/candidates/retention-copies", () => ({
  findCandidatePayloads: vi.fn().mockResolvedValue(new Map()),
}));
vi.mock("@/server/cron-auth", () => ({
  authorizeCron: vi.fn().mockResolvedValue({ ok: true, release: vi.fn() }),
}));
vi.mock("@/server/cron-runs", () => ({ startCronRun: () => ({ finish: vi.fn() }) }));
vi.mock("@/server/events/outbox", () => ({ pruneDomainEventOutbox: vi.fn().mockResolvedValue(0) }));
vi.mock("@/lib/esign/maintenance", () => ({ purgeExpiredSignatureDataGlobally: vi.fn().mockResolvedValue(0) }));
vi.mock("@harly/db", () => ({ db: { execute: vi.fn().mockResolvedValue([]) } }));

import { POST } from "./route";

const batch = (prefix: string) =>
  Array.from({ length: 25 }, (_, index) => ({ id: `${prefix}-${index}`, workspaceId: "w", thresholdMonths: 12 }));

/** Each candidate takes `ms` of the fake clock. */
function eachTakes(ms: number) {
  retention.anonymizeCandidateForRetention.mockImplementation(async () => {
    vi.advanceTimersByTime(ms);
    return "anonymized";
  });
  retention.cleanAnonymizedCandidate.mockImplementation(async () => {
    vi.advanceTimersByTime(ms);
    return "cleaned";
  });
}

const run = async () => (await POST({} as NextRequest)).json();

describe("retention cron time budget", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    retention.findDueCandidatesForRetention.mockResolvedValue(batch("due"));
    retention.findAnonymizedCandidatesToClean.mockResolvedValue(batch("old"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("processes the whole batch when there is time", async () => {
    eachTakes(10);
    expect(await run()).toMatchObject({ anonymized: 25, cleaned: 25 });
  });

  it("stops within the scheduler timeout and still moves both queues", async () => {
    eachTakes(2_000);
    const started = Date.now();
    expect(await run()).toMatchObject({ anonymized: 10, cleaned: 1 });
    expect(Date.now() - started).toBeLessThan(30_000);
  });
});
