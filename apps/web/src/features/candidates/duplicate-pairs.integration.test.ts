import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { candidates, db, jobHiringTeam, customRoles, member, user } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/features/workspaces/context", () => {
  const session = async () => ({
    organization: { id: ctx.workspaceId, name: "Twins", slug: "twins" },
    user: { id: ctx.userId, email: `${ctx.userId}@example.test`, name: ctx.userId, image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  });
  return { getWorkspaceContext: vi.fn(session), getWorkspaceContextOrNull: vi.fn(async () => null) };
});

import { dismissDuplicatePair } from "./duplicate-dismissals";
import { listDuplicatePairs } from "./duplicate-pairs";

describe.skipIf(!runPipelineIntegration)("likely duplicates of a workspace (database)", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  const scoped = `scoped-${randomUUID().slice(0, 8)}`;
  const viewer = `viewer-${randomUUID().slice(0, 8)}`;

  async function person(values: Partial<typeof candidates.$inferInsert>, workspaceId = fx.workspaceId) {
    const [row] = await db
      .insert(candidates)
      .values({ workspaceId, firstName: `F${randomUUID().slice(0, 8)}`, lastName: "Solo", email: `${randomUUID()}@example.test`, ...values })
      .returning({ id: candidates.id });
    return row!.id;
  }
  const found = async () =>
    (await listDuplicatePairs()).pairs.map((pair) => ({
      ids: [pair.first.id, pair.second.id].sort(),
      reasons: pair.assessment.reasons,
    }));
  const ids = (...list: string[]) => [...list].sort();

  let byEmail: string[];
  let byPhone: string[];
  let byName: string[];

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    await db.insert(user).values(
      [scoped, viewer].map((id) => ({ id, name: id, email: `${id}@example.test`, createdAt: new Date(), updatedAt: new Date() })),
    );
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: scoped,
      name: "Scoped",
      permissions: ["candidates:view", "candidates:edit"],
      scope: { jobAccess: "assigned", departments: [], regions: [] },
    });
    await db.insert(member).values(
      [[fx.userId, "owner"], [scoped, scoped], [viewer, "viewer"]].map(([userId, role]) => ({
        id: `member-${userId}`,
        organizationId: fx.workspaceId,
        userId: userId!,
        role: role!,
        createdAt: new Date(),
      })),
    );
    const tag = randomUUID().slice(0, 6);
    byEmail = [
      await person({ email: `twin.${tag}@gmail.com` }),
      await person({ email: `twin${tag}+jobs@googlemail.com` }),
    ];
    byPhone = [await person({ phone: "+54 11 5555-1234" }), await person({ phone: "(011) 5555 1234" })];
    byName = [
      await person({ firstName: "José", lastName: "Núñez" }),
      await person({ firstName: "Nunez", lastName: "Jose" }),
    ];
    // Deleted, anonymized and another workspace's records pair with nobody.
    await person({ firstName: "Gone", lastName: "Person" });
    await person({ firstName: "Gone", lastName: "Person", deletedAt: new Date() });
    await person({ firstName: "Gone", lastName: "Person", anonymizedAt: new Date() });
    await person({ firstName: "Gone", lastName: "Person" }, other.workspaceId);
    // Only a last name in common.
    await person({ firstName: "Ana", lastName: "Shared" });
    await person({ firstName: "Eva", lastName: "Shared" });
    ctx.workspaceId = fx.workspaceId;
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    void applicationId;
  });

  beforeEach(() => {
    ctx.userId = fx.userId;
    ctx.roleKey = "owner";
  });

  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
    const { inArray } = await import("drizzle-orm");
    await db.delete(user).where(inArray(user.id, [scoped, viewer]));
  });

  it("lists pairs that share an identity, with why, strongest first", async () => {
    const pairs = await found();
    expect(pairs).toEqual(
      expect.arrayContaining([
        { ids: ids(...byEmail), reasons: ["email"] },
        { ids: ids(...byPhone), reasons: ["phone"] },
        { ids: ids(...byName), reasons: ["name"] },
      ]),
    );
    expect(pairs).toHaveLength(3);
    expect(pairs[2]!.ids).toEqual(ids(...byName));
  });

  it("leaves out a pair marked as two people", async () => {
    await dismissDuplicatePair({
      workspaceId: fx.workspaceId,
      actorId: fx.userId,
      candidateId: byPhone[1]!,
      otherCandidateId: byPhone[0]!,
    });
    expect((await found()).map((pair) => pair.ids)).not.toContainEqual(ids(...byPhone));
  });

  it("compares only what a limited role can see, and needs edit permission", async () => {
    ctx.userId = scoped;
    ctx.roleKey = scoped;
    expect(await found()).toEqual([]);
    const job = await fx.addJob();
    await db.insert(jobHiringTeam).values({ workspaceId: fx.workspaceId, jobId: job.jobId, userId: scoped });
    const { applications } = await import("@harly/db");
    await db.insert(applications).values(
      byEmail.map((candidateId) => ({
        workspaceId: fx.workspaceId,
        candidateId,
        jobId: job.jobId,
        currentStageId: job.stages.applied!.id,
      })),
    );
    expect((await found()).map((pair) => pair.ids)).toEqual([ids(...byEmail)]);
    ctx.userId = viewer;
    ctx.roleKey = "viewer";
    await expect(listDuplicatePairs()).rejects.toThrow();
  });
});
