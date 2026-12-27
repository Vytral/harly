/**
 * What each way a person moves a candidate sends, by rule. First block: a
 * workspace with no rule, written against the code before the surfaces were
 * aligned.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { db, emailOutbox, member, workspaceSettings } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "" }));
const session = () => ({
  organization: { id: ctx.workspaceId, name: "Fixture", slug: "fixture" },
  user: { id: ctx.userId, email: "fixture@example.test", name: "Fixture" },
  role: "owner",
  roleKey: "owner",
});
const provider = vi.hoisted(() => ({ send: vi.fn() }));

vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/webhooks/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/webhooks/emit")>()),
  emitWebhookEvent: vi.fn(async () => undefined),
}));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
  emitRealtimeInvalidation: vi.fn(async () => undefined),
}));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendWorkspaceEmail: provider.send,
}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: async () => session(),
  getWorkspaceContextOrNull: async () => session(),
}));
vi.mock("@/features/workspaces/permissions-server", async () => {
  const { PERMISSIONS, unrestrictedRoleScope } = await import("@/features/workspaces/permissions");
  const allow = async () => session();
  return {
    requirePermission: allow,
    requireJobPermission: allow,
    requireApplicationPermission: allow,
    requireCandidatePermission: allow,
    requireOfferPermission: allow,
    requireInterviewPermission: allow,
    getActorPermissions: async () => [...PERMISSIONS],
    getRolePolicy: async () => ({ permissions: [...PERMISSIONS], scope: unrestrictedRoleScope() }),
  };
});
vi.mock("@/features/pipeline/session-actor", () => ({
  sessionTransitionActor: async () => allowAllActor(ctx.userId),
}));

import { bulkMoveApplications, moveApplicationStage } from "@/features/pipeline/actions";

describe.skipIf(!runPipelineIntegration)("human moves by surface (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.userId;
    await db.insert(member).values({
      id: `member-${fx.userId}`,
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "owner",
      createdAt: new Date(),
    });
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(async () => {
    provider.send.mockReset().mockResolvedValue({ messageId: "sent@example.test" });
    await setRule(null);
  });

  async function setRule(policy: "never" | "ask" | "automatic" | null) {
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, stageEmailPolicy: policy })
      .onConflictDoUpdate({
        target: workspaceSettings.organizationId,
        set: { stageEmailPolicy: policy },
      });
  }

  const add = () => fx.addApplication({ stageId: fx.stages.screening!.id });
  const emailsOf = (applicationId: string) =>
    db
      .select()
      .from(emailOutbox)
      .where(
        and(
          eq(emailOutbox.workspaceId, fx.workspaceId),
          sql`${emailOutbox.payload}->>'applicationId' = ${applicationId}`,
        ),
      );
  const move = (applicationId: string, notifyCandidate?: boolean) =>
    moveApplicationStage({
      workspaceId: fx.workspaceId,
      applicationId,
      fromStageId: null,
      toStageId: fx.stages.interview!.id,
      ...(notifyCandidate === undefined ? {} : { notifyCandidate }),
    });

  describe("with no rule", () => {
    it.each([
      ["a board drag", undefined, 0],
      ["a confirmation left unticked", false, 0],
      ["a confirmation ticked", true, 1],
    ] as const)("%s", async (_name, choice, sent) => {
      const { applicationId } = await add();
      expect((await move(applicationId, choice)).success).toBe(true);
      const rows = await emailsOf(applicationId);
      expect(rows).toHaveLength(sent);
      if (sent) expect(rows[0]!.sendAt).toBeNull();
    });

    it.each([
      ["left unticked", false, 0],
      ["ticked", true, 1],
    ] as const)("a bulk confirmation %s", async (_name, choice, sent) => {
      const added = [await add(), await add()];
      const result = await bulkMoveApplications({
        workspaceId: fx.workspaceId,
        applicationIds: added.map((item) => item.applicationId),
        toStageId: fx.stages.interview!.id,
        notifyCandidate: choice,
      });
      expect(result.success).toBe(true);
      for (const item of added) expect(await emailsOf(item.applicationId)).toHaveLength(sent);
    });
  });
});
