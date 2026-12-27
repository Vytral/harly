import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db, member } from "@harly/db";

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
// Queueing is real; nothing is handed to a provider.
vi.mock("@/lib/email/outbox-processor", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email/outbox-processor")>()),
  processEmailOutbox: vi.fn(async () => ({ processed: 0, sent: 0, failed: 0, skipped: 0 })),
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

import { decideMany } from "./decide";
import { decideInputs, prepareRow, runRow } from "./testing/stage-email-harness";
import { STAGE_EMAIL_MATRIX } from "./testing/stage-email-matrix";

describe.skipIf(!runPipelineIntegration)("candidate email matrix (database)", () => {
  let fx: PipelineFixture;
  let deliver: (ids: string[]) => Promise<unknown>;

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
    const real = await vi.importActual<typeof import("@/lib/email/outbox-processor")>(
      "@/lib/email/outbox-processor",
    );
    deliver = (ids) => real.processEmailOutbox({ ids, workspaceId: fx.workspaceId });
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  it.each(STAGE_EMAIL_MATRIX.map((row) => [row.name, row] as const))("%s", async (_name, row) => {
    const prepared = await prepareRow(fx, row);
    const decisions = await decideMany(decideInputs(fx, prepared));
    const observed = await runRow(fx, prepared, deliver);

    expect(observed).toEqual({
      emails: row.emails,
      portal: row.portal ?? null,
      refused: row.refused ?? false,
      cancelsHeld: row.cancelsHeld ?? false,
    });

    // A refusal by a transition rule is not decide()'s to foresee.
    if (row.refused) return;
    const answers = decisions.map(({ candidate }) => {
      if (!candidate) return null;
      const queued = candidate.send ? candidate : candidate.queue;
      return {
        queued: Boolean(queued),
        inHours: queued?.sendAt ? Math.round((queued.sendAt.getTime() - Date.now()) / 3_600_000) : null,
        blocked: !candidate.send && candidate.reason === "suppressed",
      };
    });
    const real = row.emails.map((email) => ({
      queued: Boolean(email),
      inHours: email?.inHours ?? null,
      blocked: email?.blocked ?? false,
    }));
    if (row.decideDiffers) {
      expect(answers).not.toEqual(real);
      expect(answers).toEqual([{ queued: true, inHours: 24, blocked: false }]);
      return;
    }
    expect(answers).toEqual(real);
    expect(decisions.map(({ candidate }) => Boolean(candidate?.portal))).toEqual(
      decisions.map(() => Boolean(row.portal)),
    );
  });
});
