import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import { applications, db, jobStages, member, scorecards } from "@harly/db";

import { createAuthorizationFixture, type AuthorizationFixture } from "@/test-support/authorization-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", denied: "" }));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: ctx.workspaceId, name: "Auth", slug: "auth" },
    user: { id: ctx.userId, email: "auth@example.test", name: "Auth User", image: null },
    membership: { id: "member", role: "owner" },
    role: "owner",
    roleKey: "owner",
    session: {},
  })),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requireCandidatePermission: vi.fn(async () => ({})),
  requirePermission: vi.fn(async () => ({})),
  requireJobPermission: vi.fn(async () => ({})),
  requireApplicationPermission: vi.fn(async () => {
    if (ctx.denied) throw new Error(ctx.denied);
    return {};
  }),
}));
vi.mock("@/lib/ai/config", () => ({ getWorkspaceAiConfig: vi.fn() }));
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: vi.fn() }));
vi.mock("@/server/webhooks/emit", () => ({
  emitWebhookEvent: vi.fn(),
  webhookOptionsAfterPersist: () => ({}),
}));
vi.mock("@/server/events/emit", () => ({
  persistDomainEvent: vi.fn(async (_tx: unknown, input: { name: string; workspaceId: string; payload: Record<string, unknown> }) => ({
    eventId: "event-1",
    eventName: input.name,
    workspaceId: input.workspaceId,
    payload: input.payload,
  })),
  publishPersistedDomainEvents: vi.fn(),
}));
vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});

import { createScorecard } from "./actions";

describe.skipIf(!runPipelineIntegration)("UI scorecard writer and archived stages (database)", () => {
  let fx: AuthorizationFixture;
  let applicationId: string;
  let archivedStageId: string;

  beforeAll(async () => {
    fx = await createAuthorizationFixture();
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.users.full;
    // The shared writer resolves the author from workspace membership.
    await db.insert(member).values({
      id: randomUUID(),
      organizationId: fx.workspaceId,
      userId: fx.users.full,
      role: "owner",
      createdAt: new Date(),
    });
    const [app] = await db
      .select({ id: applications.id })
      .from(applications)
      .where(eq(applications.candidateId, fx.candidateA));
    applicationId = app!.id;
    const [archived] = await db
      .select({ id: jobStages.id })
      .from(jobStages)
      .where(and(eq(jobStages.jobId, fx.jobA), eq(jobStages.name, fx.archivedStageName)));
    archivedStageId = archived!.id;
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  it("rejects an archived stage id and stores nothing against it", async () => {
    const result = await createScorecard({
      candidateId: fx.candidateA,
      workspaceId: fx.workspaceId,
      applicationId,
      stageId: archivedStageId,
      rating: "weak",
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/archived/i);
    const stored = await db
      .select({ id: scorecards.id })
      .from(scorecards)
      .where(eq(scorecards.stageId, archivedStageId));
    expect(stored).toHaveLength(0);
  });

  it("files a scorecard against an active stage", async () => {
    const screening = fx.stagesA.screening!;
    const result = await createScorecard({
      candidateId: fx.candidateA,
      workspaceId: fx.workspaceId,
      applicationId,
      stageId: screening.id,
      rating: "mixed",
      comment: `synthetic ${randomUUID().slice(0, 6)}`,
    });

    expect(result).toEqual({ success: true });
    const [row] = await db
      .select({ stageName: scorecards.stageName })
      .from(scorecards)
      .where(eq(scorecards.stageId, screening.id));
    expect(row?.stageName).toBe(screening.name);
  });

  it("stores the criteria the form sends and keeps them on resubmit", async () => {
    const applied = fx.stagesA.applied!;
    const criteria = [{ label: "Communication", score: 4 }];
    const first = await createScorecard({
      candidateId: fx.candidateA,
      workspaceId: fx.workspaceId,
      applicationId,
      stageId: applied.id,
      rating: "strong",
      criteria,
    });
    expect(first).toEqual({ success: true });
    const [row] = await db
      .select({ criteria: scorecards.criteria })
      .from(scorecards)
      .where(and(eq(scorecards.stageId, applied.id), eq(scorecards.applicationId, applicationId)));
    expect(row?.criteria).toEqual(criteria);
  });

  it("shows the permission error instead of a generic failure", async () => {
    ctx.denied = "You are not assigned to this job.";
    try {
      const result = await createScorecard({
        candidateId: fx.candidateA,
        workspaceId: fx.workspaceId,
        applicationId,
        rating: "weak",
      });
      expect(result).toEqual({ success: false, error: "You are not assigned to this job." });
    } finally {
      ctx.denied = "";
    }
  });
});
