import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { applications, candidateDeletionJobs, candidates, customRoles, db, member } from "@harly/db";

import {
  createAuthorizationFixture,
  type ActorKey,
  type AuthorizationFixture,
} from "@/test-support/authorization-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({
  workspaceId: "",
  userId: "",
  roleKey: "owner",
}));

vi.mock("server-only", () => ({}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: ctx.workspaceId, name: "Auth", slug: "auth" },
    user: { id: ctx.userId, email: "auth@example.test", name: "Auth User", image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  })),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));

import { and, eq } from "drizzle-orm";

import {
  listTrashedCandidates,
  permanentlyDeleteCandidate,
  restoreCandidate,
  trashCandidate,
  trashCandidates,
} from "./data";

describe.skipIf(!runPipelineIntegration)("trashed candidates respect candidate scope (database)", () => {
  let fx: AuthorizationFixture;
  let trashedOnA: string;
  let trashedOnB: string;
  let trashedUnlinked: string;

  function actAs(key: ActorKey) {
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.users[key];
    ctx.roleKey = fx.roleKeys[key];
  }

  async function trashedCandidate(first: string, jobId: string | null, stageId: string | null) {
    const [row] = await db
      .insert(candidates)
      .values({
        workspaceId: fx.workspaceId,
        firstName: first,
        lastName: `Trash ${randomUUID().slice(0, 6)}`,
        email: `${randomUUID()}@example.test`,
        deletedAt: new Date(),
      })
      .returning({ id: candidates.id });
    if (jobId && stageId) {
      await db.insert(applications).values({
        workspaceId: fx.workspaceId,
        candidateId: row.id,
        jobId,
        currentStageId: stageId,
      });
    }
    return row.id;
  }

  beforeAll(async () => {
    fx = await createAuthorizationFixture();
    trashedOnA = await trashedCandidate("TrashA", fx.jobA, fx.stagesA.screening!.id);
    trashedOnB = await trashedCandidate("TrashB", fx.jobB, fx.stagesB.screening!.id);
    trashedUnlinked = await trashedCandidate("TrashUnlinked", null, null);
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  it("shows a scoped caller only the unfinished deletions of their own people, and only if they may delete", async () => {
    const stuckOnA = await trashedCandidate("StuckA", fx.jobA, fx.stagesA.screening!.id);
    const jobs = await db
      .insert(candidateDeletionJobs)
      .values(
        [stuckOnA, trashedOnB].map((candidateId) => ({
          workspaceId: fx.workspaceId,
          candidateId,
          requestedBy: "auth@example.test",
          status: "failed" as const,
        })),
      )
      .returning({ id: candidateDeletionJobs.id });
    const role = and(eq(customRoles.workspaceId, fx.workspaceId), eq(customRoles.key, fx.roleKeys.scoped));
    const [stored] = await db.select({ permissions: customRoles.permissions }).from(customRoles).where(role);
    const permissions = stored!.permissions as string[];
    actAs("scoped");
    await db.insert(member).values({
      id: randomUUID(),
      organizationId: fx.workspaceId,
      userId: fx.users.scoped,
      role: fx.roleKeys.scoped,
      createdAt: new Date(),
    });
    try {
      await db.update(customRoles).set({ permissions: [...permissions.filter((p) => p !== "candidates:delete"), "candidates:delete"] }).where(role);
      const rows = await listTrashedCandidates();
      expect(rows.map((row) => row.id)).toEqual([stuckOnA]);
      expect(rows[0]!.deletion?.state).toBe("retrying");

      await db.update(customRoles).set({ permissions: permissions.filter((p) => p !== "candidates:delete") }).where(role);
      expect(await listTrashedCandidates()).toEqual([]);
    } finally {
      await db.update(customRoles).set({ permissions }).where(role);
      await db.delete(member).where(eq(member.userId, fx.users.scoped));
      for (const job of jobs) await db.delete(candidateDeletionJobs).where(eq(candidateDeletionJobs.id, job.id));
    }
  });

  it("lists every trashed candidate in the workspace for an unrestricted caller", async () => {
    actAs("full");
    const ids = (await listTrashedCandidates()).map((row) => row.id);
    expect(ids).toEqual(expect.arrayContaining([trashedOnA, trashedOnB, trashedUnlinked]));
  });

  async function isTrashed(id: string) {
    const [row] = await db
      .select({ deletedAt: candidates.deletedAt })
      .from(candidates)
      .where(eq(candidates.id, id));
    return row?.deletedAt != null;
  }

  it("restores only in-scope candidates for a scoped caller", async () => {
    actAs("scoped");
    expect(await restoreCandidate(trashedOnB)).toMatchObject({ ok: false });
    expect(await isTrashed(trashedOnB)).toBe(true);
    expect(await restoreCandidate(trashedOnA)).toEqual({ ok: true });
    expect(await isTrashed(trashedOnA)).toBe(false);
  });

  it("trashes only in-scope candidates for a scoped caller", async () => {
    actAs("scoped");
    expect(await trashCandidate(fx.candidateB)).toMatchObject({ ok: false });
    expect(await isTrashed(fx.candidateB)).toBe(false);
    expect(await trashCandidate(fx.candidateA)).toEqual({ ok: true });
    expect(await isTrashed(fx.candidateA)).toBe(true);
  });

  it("refuses to purge an out-of-scope trashed candidate, but system callers may", async () => {
    actAs("scoped");
    expect(await permanentlyDeleteCandidate(trashedOnB, "test")).toMatchObject({ ok: false });
    expect(await isTrashed(trashedOnB)).toBe(true);

    // The deletion worker passes the workspace id and has no person scope.
    const system = await permanentlyDeleteCandidate(trashedOnB, "system", fx.workspaceId);
    expect(system.ok).toBe(true);
  });

  it("lets an explicit bypass (DSAR erasure) act outside the caller's scope", async () => {
    actAs("scoped");
    expect(await trashCandidate(fx.candidateB, { bypassRoleScope: true })).toEqual({ ok: true });
    expect(await isTrashed(fx.candidateB)).toBe(true);
  });

  describe("hired candidates", () => {
    let hiredId: string;
    let activeId: string;

    beforeAll(async () => {
      for (const status of ["hired", "active"] as const) {
        const [row] = await db
          .insert(candidates)
          .values({
            workspaceId: fx.workspaceId,
            firstName: `Hire${status}`,
            lastName: `Guard ${randomUUID().slice(0, 6)}`,
            email: `${randomUUID()}@example.test`,
          })
          .returning({ id: candidates.id });
        await db.insert(applications).values({
          workspaceId: fx.workspaceId,
          candidateId: row.id,
          jobId: fx.jobA,
          currentStageId: fx.stagesA.screening!.id,
          status,
        });
        if (status === "hired") hiredId = row.id;
        else activeId = row.id;
      }
    });

    it("refuses to trash a candidate with a hired application, one at a time", async () => {
      actAs("full");
      const result = await trashCandidate(hiredId);
      expect(result).toMatchObject({ ok: false });
      expect(await isTrashed(hiredId)).toBe(false);
    });

    it("skips hired candidates in a bulk trash and trashes the rest", async () => {
      actAs("full");
      const result = await trashCandidates([hiredId, activeId]);
      expect(result).toMatchObject({ ok: true, count: 1, ids: [activeId] });
      expect(await isTrashed(hiredId)).toBe(false);
      expect(await isTrashed(activeId)).toBe(true);
    });

    it("lets a legal erasure trash a hired candidate explicitly", async () => {
      actAs("full");
      expect(await trashCandidate(hiredId, { allowHired: true })).toEqual({ ok: true });
      expect(await isTrashed(hiredId)).toBe(true);
    });
  });
});
