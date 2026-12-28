import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const work = vi.hoisted(() => ({
  searchMs: 0,
  candidateMs: 0,
  searched: [] as number[],
  anonymized: [] as string[],
  cleaned: [] as string[],
}));
const people = (prefix: string) => Array.from({ length: 25 }, (_, i) => ({ id: `${prefix}${i}`, workspaceId: "w", thresholdMonths: 12 }));
const spend = (ms: number) => vi.setSystemTime(Date.now() + ms);

vi.mock("@/features/candidates/retention", () => ({
  findDueCandidatesForRetention: async () => people("due"),
  findAnonymizedCandidatesToClean: async () => people("old"),
  anonymizeCandidateForRetention: async (id: string) => {
    spend(work.candidateMs);
    work.anonymized.push(id);
    return "anonymized";
  },
  cleanAnonymizedCandidate: async (id: string) => {
    spend(work.candidateMs);
    work.cleaned.push(id);
    return "cleaned";
  },
}));
vi.mock("@/features/candidates/retention-copies", () => ({
  findCandidatePayloads: async (refs: unknown[]) => {
    spend(work.searchMs);
    work.searched.push(refs.length);
    return new Map();
  },
}));
vi.mock("@/server/cron-auth", () => ({ authorizeCron: async () => ({ ok: true, release: async () => undefined }) }));
vi.mock("@/server/cron-runs", () => ({ startCronRun: () => ({ finish: async () => undefined }) }));
vi.mock("@/server/events/outbox", () => ({ pruneDomainEventOutbox: async () => 0 }));
vi.mock("@/lib/esign/maintenance", () => ({ purgeExpiredSignatureDataGlobally: async () => ({}) }));
vi.mock("@harly/db", () => ({ db: { execute: async () => [] } }));

import { POST } from "./route";

const run = async () => {
  const start = Date.now();
  await POST(new NextRequest("https://ci.example.invalid/api/cron/retention-enforcement", { method: "POST" }));
  return Date.now() - start;
};

describe("a retention run stays inside the scheduler's time", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(work, { searchMs: 0, candidateMs: 0, searched: [], anonymized: [], cleaned: [] });
  });
  afterEach(() => vi.useRealTimers());

  it("takes the whole batch when there is time", async () => {
    await run();
    expect(work.anonymized).toHaveLength(25);
    expect(work.cleaned).toHaveLength(25);
  });

  it("starts no search or candidate it has no time for, and serves both queues", async () => {
    Object.assign(work, { searchMs: 11_000, candidateMs: 400 });

    expect(await run()).toBeLessThan(25_000);

    expect(work.searched).toHaveLength(1);
    expect(work.searched[0]).toBeLessThan(50);
    expect(work.anonymized.length).toBeGreaterThan(0);
    expect(work.cleaned.length).toBeGreaterThan(0);
  });

  it("still moves on when the search alone uses the time", async () => {
    Object.assign(work, { searchMs: 26_000, candidateMs: 400 });

    await run();

    expect(work.anonymized).toEqual(["due0"]);
    expect(work.cleaned).toEqual(["old0"]);
  });
});
