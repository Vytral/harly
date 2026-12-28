import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";

vi.mock("server-only", () => ({}));
const stored = vi.hoisted(() => ({ files: new Map<string, Buffer>(), read: [] as string[], aiCalls: 0, ai: null as null | object, answer: "" }));
vi.mock("@/lib/storage", () => ({
  storage: {
    read: async (key: string) => {
      stored.read.push(key);
      const file = stored.files.get(key);
      if (!file) throw new Error("no such object");
      return file;
    },
  },
}));
vi.mock("@/lib/storage-validation", async (load) => ({ ...(await load<object>()), isWorkspaceStorageKey: () => true }));
vi.mock("@/lib/resume/storage-key", () => ({ resumeKeyFromUrl: (url: string) => url }));
vi.mock("@/lib/ai/config", () => ({ getWorkspaceAiConfig: async () => stored.ai, loadResumeAnonymization: async () => false }));
vi.mock("@/lib/ai/surfaces/parse-resume", () => ({
  parseResumeStructured: async () => {
    stored.aiCalls += 1;
    return { summary: stored.answer, skills: ["React"], experienceYears: 1, experience: [], education: [] };
  },
}));

import { candidateFiles, candidates, db, organization, rateLimitBuckets, sampleDataItems } from "@harly/db";

import { retryUnreadResumes } from "./retry-resume-parse";
import { claimReading, purgeReadings, recordReading } from "@/lib/resume/reading-status";

// Needs a migrated Postgres (DATABASE_URL); runs with the rate limit flows.
const run = process.env.RUN_RATE_LIMIT_INTEGRATION === "1" ? describe : describe.skip;
const HOUR = 60 * 60_000;

run("resumes stored but not read", () => {
  const workspaceId = `retry-${randomUUID()}`;
  const now = Date.now();
  let candidateId: string;
  const text = "Ada Lovelace\n\nBuilt analytical engines and wrote the first programs for them, with care for detail.";

  async function addFile(name: string, ageMs: number, content?: Buffer, candidate = candidateId) {
    if (content) stored.files.set(name, content);
    const [row] = await db
      .insert(candidateFiles)
      .values({ workspaceId, candidateId: candidate, fileName: `${name}.txt`, fileUrl: name, createdAt: new Date(now - ageMs) })
      .returning({ id: candidateFiles.id });
    return row!.id;
  }
  const addCandidate = async () =>
    (
      await db
        .insert(candidates)
        .values({ workspaceId, firstName: "Ada", lastName: "Lovelace", email: `${randomUUID()}@example.test` })
        .returning({ id: candidates.id })
    )[0]!.id;
  /** Reads of this suite's files only. */
  const reads = (prefix: string) => stored.read.filter((key) => key.startsWith(prefix)).length;
  const runJob = async (times: number) => {
    for (let i = 0; i < times; i += 1) await retryUnreadResumes(now);
  };

  beforeAll(async () => {
    await db.insert(organization).values({ id: workspaceId, name: "Retry", slug: workspaceId, createdAt: new Date() });
  });
  beforeEach(async () => {
    await db.delete(candidates).where(eq(candidates.workspaceId, workspaceId));
    await db.delete(sampleDataItems).where(eq(sampleDataItems.workspaceId, workspaceId));
    candidateId = await addCandidate();
    stored.files.clear();
    stored.read = [];
    stored.aiCalls = 0;
    stored.ai = null;
    stored.answer = "Summary";
  });
  afterAll(async () => {
    await db.delete(organization).where(eq(organization.id, workspaceId));
    await purgeReadings();
  });

  it("saves what was read from a file that carries a NUL, and asks the AI once", async () => {
    stored.ai = { provider: "anthropic", modelId: "m" };
    stored.answer = "Summary \u0000 with half a pair \ud800 in it";
    const id = await addFile("nul", HOUR, Buffer.from(text));

    await runJob(3);

    const [file] = await db.select().from(candidateFiles).where(eq(candidateFiles.id, id));
    expect(file!.parsedSummary).toBe("Summary  with half a pair  in it");
    expect([stored.aiCalls, reads("nul")]).toEqual([1, 1]);
  });

  it("saves a JSON resume that carries a NUL", async () => {
    const resume = JSON.stringify({ basics: { name: "Ada", summary: "Engines\u0000 and programs" } });
    const id = await addFile("json", HOUR, Buffer.from(resume));

    await runJob(2);

    const [file] = await db.select().from(candidateFiles).where(eq(candidateFiles.id, id));
    expect(file!.parsedSummary).toBe("Engines and programs");
  });

  it("asks the AI once and tries twice when the save keeps failing", async () => {
    stored.ai = { provider: "anthropic", modelId: "m" };
    const id = await addFile("unsaved", HOUR, Buffer.from(text));
    const original = db.update.bind(db);
    const refusing = vi.spyOn(db, "update").mockImplementation(((table: unknown) => {
      if (table === candidateFiles) throw new Error("the database refused the save");
      return original(table as never);
    }) as never);

    try {
      await runJob(5);
    } finally {
      refusing.mockRestore();
    }

    expect([stored.aiCalls, reads("unsaved")]).toEqual([1, 2]);
    const [file] = await db.select().from(candidateFiles).where(eq(candidateFiles.id, id));
    expect(file!.parsedAt).toBeNull();
  });

  it("reaches older files past five that always fail", async () => {
    for (let i = 0; i < 5; i += 1) await addFile(`missing-${i}`, HOUR + i);
    const older = await addFile("older", 3 * HOUR, Buffer.from(text));

    await runJob(4);

    expect(reads("missing-")).toBe(10);
    const [file] = await db.select().from(candidateFiles).where(eq(candidateFiles.id, older));
    expect(file!.parsedAt).not.toBeNull();
  });

  it("does not count a turn in which the reader was busy", async () => {
    const id = await addFile("busy", HOUR, Buffer.from(text));
    expect(await claimReading(id)).toBe(1);
    await recordReading(id, "busy");
    expect(await claimReading(id)).toBe(1);
  });

  it("leaves out new, old and sample files", async () => {
    await addFile("fresh", 60_000, Buffer.from(text));
    await addFile("ancient", 30 * 24 * HOUR, Buffer.from(text));
    const sample = await addCandidate();
    await db.insert(sampleDataItems).values({ workspaceId, entityType: "candidate", entityId: sample, batchId: randomUUID() });
    await addFile("sample", HOUR, Buffer.from(text), sample);

    await runJob(1);

    expect([reads("fresh"), reads("ancient"), reads("sample")]).toEqual([0, 0, 0]);
  });

  it("removes rows that expired and those of files that are gone", async () => {
    const kept = await addFile("kept", HOUR);
    const rows = {
      expired: { key: `resume-read:pdf-text:${randomUUID()}`, resetAt: new Date(now - 1) },
      live: { key: `resume-read:pdf-text:${randomUUID()}`, resetAt: new Date(now + 60_000) },
      oldCount: { key: `resume-tried:${kept}`, resetAt: new Date(now - 1) },
      orphan: { key: `resume-unreadable:${randomUUID()}`, resetAt: new Date("2999-01-01") },
      ofAFile: { key: `resume-unreadable:${kept}`, resetAt: new Date("2999-01-01") },
    };
    await db.insert(rateLimitBuckets).values(Object.values(rows).map((row) => ({ ...row, count: 2 })));

    // An expired count is as good as none, swept or not.
    expect(await claimReading(kept, new Date(now))).toBe(1);
    await db.update(rateLimitBuckets).set({ resetAt: new Date(now - 1) }).where(eq(rateLimitBuckets.key, rows.oldCount.key));
    await purgeReadings(new Date(now));

    const keys = Object.values(rows).map((row) => row.key);
    const left = await db.select({ key: rateLimitBuckets.key }).from(rateLimitBuckets).where(inArray(rateLimitBuckets.key, keys));
    expect(left.map((row) => row.key).sort()).toEqual([rows.live.key, rows.ofAFile.key].sort());
    await db.delete(rateLimitBuckets).where(inArray(rateLimitBuckets.key, keys));
  });
});
