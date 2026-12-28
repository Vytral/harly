import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

vi.mock("server-only", () => ({}));
const read = vi.hoisted(() => ({ files: [] as string[], unread: undefined as "later" | "refused" | undefined }));
vi.mock("@/features/candidates/resume-details", () => ({
  parseCandidateFileDetails: async (input: { fileName: string }) => {
    read.files.push(input.fileName);
    return { summary: null, skills: [], education: null, experienceYears: null, experience: [], educationItems: [], unread: read.unread };
  },
  hasParsedResumeDetails: () => false,
}));

import { candidateFiles, candidates, db, organization } from "@harly/db";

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
