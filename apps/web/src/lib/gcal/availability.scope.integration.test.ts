import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { customRoles, db, interviews } from "@harly/db";
import { and, eq, inArray } from "drizzle-orm";

import {
  createAuthorizationFixture,
  RECRUITER_PERMISSIONS,
  type ActorKey,
  type AuthorizationFixture,
} from "@/test-support/authorization-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));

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

import { checkAvailability } from "./availability";

describe.skipIf(!runPipelineIntegration)("availability: the candidate's interviews (database)", () => {
  let fx: AuthorizationFixture;
  const at = new Date(Date.now() + 2 * 3_600_000);
  const window = { timeMin: at, timeMax: new Date(at.getTime() + 30 * 60_000) };

  function actAs(key: ActorKey) {
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.users[key];
    ctx.roleKey = fx.roleKeys[key];
  }

  async function conflicts(excludeInterviewId?: string) {
    const result = await checkAvailability({ ...window, candidateId: fx.candidateAB, excludeInterviewId });
    expect(result.error).toBeUndefined();
    return result.candidateConflicts.map((conflict) => conflict.interviewId);
  }

  beforeAll(async () => {
    fx = await createAuthorizationFixture();
    await db
      .update(customRoles)
      .set({ permissions: [...RECRUITER_PERMISSIONS, "interviews:manage"] })
      .where(
        and(
          eq(customRoles.workspaceId, fx.workspaceId),
          inArray(customRoles.key, [fx.roleKeys.scoped, fx.roleKeys.full]),
        ),
      );
    // The candidate's two interviews, one per job, at the same time.
    await db.update(interviews).set({ scheduledAt: at }).where(eq(interviews.workspaceId, fx.workspaceId));
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  it("reports only interviews on jobs inside the caller's scope", async () => {
    actAs("full");
    expect(await conflicts()).toHaveLength(2);
    actAs("scoped");
    expect(await conflicts()).toHaveLength(1);
  });

  it("does not count the interview being edited against itself", async () => {
    actAs("full");
    const [own, other] = await conflicts();
    expect(await conflicts(own)).toEqual([other]);
  });

  it("answers nothing to a role without interviews:manage", async () => {
    actAs("plain");
    const result = await checkAvailability({ ...window, candidateId: fx.candidateAB });
    expect(result.candidateConflicts).toEqual([]);
    expect(result.error).toBeTruthy();
  });
});
