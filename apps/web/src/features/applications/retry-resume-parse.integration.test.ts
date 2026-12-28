import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";

vi.mock("server-only", () => ({}));
const read = vi.hoisted(() => ({ files: [] as string[], unread: undefined as "later" | "refused" | undefined }));
vi.mock("@/features/candidates/resume-details", () => ({
  parseCandidateFileDetails: async (input: { fileName: string }) => {
    read.files.push(input.fileName);
    return { summary: null, skills: [], education: null, experienceYears: null, experience: [], educationItems: [], unread: read.unread };
  },
  hasParsedResumeDetails: () => false,
}));

import { candidateFiles, candidates, db, organization, rateLimitBuckets } from "@harly/db";

import { purgeReadings } from "@/lib/resume/reading-status";

import { retryUnreadResumes } from "./retry-resume-parse";

// Needs a migrated Postgres (DATABASE_URL); runs with the rate limit flows.
const run = process.env.RUN_RATE_LIMIT_INTEGRATION === "1" ? describe : describe.skip;

run("resumes stored but never read", () => {
  const workspaceId = `retry-${randomUUID()}`;
  const names = { newer: `${randomUUID()}.pdf`, older: `${randomUUID()}.pdf`, fresh: `${randomUUID()}.pdf`, ancient: `${randomUUID()}.pdf` };
  const now = Date.now();
  const mine = () => read.files.filter((name) => Object.values(names).includes(name));

  beforeAll(async () => {
    await db.insert(organization).values({ id: workspaceId, name: "Retry", slug: workspaceId, createdAt: new Date() });
    const [candidate] = await db
      .insert(candidates)
      .values({ workspaceId, firstName: "Ada", lastName: "Lovelace", email: `${workspaceId}@example.test` })
      .returning({ id: candidates.id });
    const file = (fileName: string, ageMs: number) => ({
      workspaceId,
      candidateId: candidate!.id,
      fileName,
      fileUrl: "/uploads/none",
      createdAt: new Date(now - ageMs),
    });
    await db.insert(candidateFiles).values([
      file(names.older, 3 * 60 * 60_000),
      file(names.newer, 60 * 60_000),
      file(names.fresh, 60_000),
      file(names.ancient, 30 * 24 * 60 * 60_000),
    ]);
  });
  afterAll(async () => {
    await db.delete(organization).where(eq(organization.id, workspaceId));
  });

  it("removes marks that expired and records of files that are gone", async () => {
    const [kept] = await db.select({ id: candidateFiles.id }).from(candidateFiles).where(eq(candidateFiles.fileName, names.older));
    const rows = {
      expired: { key: `resume-read:pdf-text:${randomUUID()}`, resetAt: new Date(now - 1) },
      live: { key: `resume-read:pdf-text:${randomUUID()}`, resetAt: new Date(now + 60_000) },
      orphan: { key: `resume-tried:${randomUUID()}`, resetAt: new Date("2999-01-01") },
      ofAFile: { key: `resume-tried:${kept!.id}`, resetAt: new Date("2999-01-01") },
    };
    await db.insert(rateLimitBuckets).values(Object.values(rows).map((row) => ({ ...row, count: 1 })));

    await purgeReadings(new Date(now));

    const left = await db
      .select({ key: rateLimitBuckets.key })
      .from(rateLimitBuckets)
      .where(inArray(rateLimitBuckets.key, Object.values(rows).map((row) => row.key)));
    expect(left.map((row) => row.key).sort()).toEqual([rows.live.key, rows.ofAFile.key].sort());
    await db.delete(rateLimitBuckets).where(inArray(rateLimitBuckets.key, [rows.live.key, rows.ofAFile.key]));
  });

  it("takes them again until they have been tried, newest first", async () => {
    read.unread = "later";
    await retryUnreadResumes(now);
    expect(mine()).toEqual([names.newer, names.older]);

    read.files = [];
    read.unread = "refused";
    await retryUnreadResumes(now);
    expect(mine()).toEqual([names.newer, names.older]);

    read.files = [];
    await retryUnreadResumes(now);
    expect(mine()).toEqual([]);
  });
});
