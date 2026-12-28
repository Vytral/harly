import { randomUUID } from "node:crypto";

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const context = vi.hoisted(() => ({
  workspaceId: `candidate-readings-it-${Math.random().toString(36).slice(2)}`,
  userId: `candidate-readings-user-${Math.random().toString(36).slice(2)}`,
}));
const storageMock = vi.hoisted(() => ({
  delete: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: vi.fn().mockResolvedValue({
    organization: { id: context.workspaceId },
    user: { id: context.userId, email: "deleter@example.test" },
  }),
  requireCandidatePermission: vi.fn().mockResolvedValue(undefined),
  getRolePolicy: vi.fn().mockResolvedValue({
    permissions: [],
    scope: { jobAccess: "all", departments: [], regions: [] },
  }),
}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: async () => ({
    organization: { id: context.workspaceId },
    user: { id: context.userId, email: "deleter@example.test" },
  }),
}));
vi.mock("@/features/ai-chat/data", () => ({
  deleteConversationsForCandidate: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/storage", () => ({ storage: storageMock }));
vi.mock("@/lib/gcal/sync", () => ({ cancelInterviewGCalEvent: vi.fn() }));
vi.mock("@/lib/outlook/teams-sync", () => ({
  cancelInterviewTeamsMeeting: vi.fn(),
}));
vi.mock("@/lib/zoom/sync", () => ({ cancelInterviewZoomMeeting: vi.fn() }));
vi.mock("@/lib/jitsi/sync", () => ({
  cancelInterviewJitsiMeeting: vi.fn(),
}));

const integration =
  process.env.RUN_CANDIDATE_DELETION_INTEGRATION === "1"
    ? describe
    : describe.skip;

import { candidateFiles, candidates, db, organization, rateLimitBuckets, user } from "@harly/db";
import { eq, inArray } from "drizzle-orm";
import { permanentlyDeleteCandidate } from "./data";

integration("erasing a candidate and what was recorded about reading their files", () => {
  beforeAll(async () => {
    await db.insert(organization).values({ id: context.workspaceId, name: "Readings", slug: context.workspaceId, createdAt: new Date() });
    await db.insert(user).values({ id: context.userId, name: "Deleter", email: `${context.userId}@example.test`, createdAt: new Date(), updatedAt: new Date() });
  });
  afterAll(async () => {
    await db.delete(organization).where(eq(organization.id, context.workspaceId));
    await db.delete(user).where(eq(user.id, context.userId));
  });

  it("forgets what was recorded about reading the files it erases", async () => {
    const [candidate] = await db
      .insert(candidates)
      .values({
        workspaceId: context.workspaceId,
        firstName: "Read",
        lastName: "Once",
        email: `${randomUUID()}@example.test`,
        deletedAt: new Date(),
      })
      .returning({ id: candidates.id });
    const hash = randomUUID().replaceAll("-", "").repeat(2);
    const [file] = await db
      .insert(candidateFiles)
      .values({
        workspaceId: context.workspaceId,
        candidateId: candidate!.id,
        fileName: "resume.pdf",
        fileUrl: `workspaces/${context.workspaceId}/resumes/${candidate!.id}.pdf`,
        contentHash: hash,
      })
      .returning({ id: candidateFiles.id });
    const readings = [`resume-tried:${file!.id}`, `resume-read:pdf-text:${hash}`, `resume-read:pdf-photo:${hash}`];
    await db.insert(rateLimitBuckets).values(readings.map((key) => ({ key, count: 2, resetAt: new Date("2999-01-01") })));

    await expect(
      permanentlyDeleteCandidate(candidate!.id, context.userId, context.workspaceId),
    ).resolves.toMatchObject({ ok: true });
    expect(await db.select().from(rateLimitBuckets).where(inArray(rateLimitBuckets.key, readings))).toHaveLength(0);
  });
});
