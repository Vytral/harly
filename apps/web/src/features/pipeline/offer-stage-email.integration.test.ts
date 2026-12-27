import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { db, offers } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "" }));
const mail = vi.hoisted(() => ({
  sendPipelineEmails: vi.fn(async (_workspaceId: string, emails: unknown[]) => ({
    queued: emails.length,
    sent: emails.length,
    failed: 0,
  })),
}));
vi.mock("@/features/pipeline/emails", () => mail);
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: async () => ({ organization: { id: ctx.workspaceId }, user: { id: ctx.userId } }),
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: async () => undefined,
  requireJobPermission: async () => undefined,
  requireApplicationPermission: async () => undefined,
}));
vi.mock("@/features/pipeline/session-actor", () => ({
  sessionTransitionActor: async () => allowAllActor(ctx.userId),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { bulkMoveApplications, emailCandidateStageUpdate, moveApplicationStage } from "./actions";

// The dashboard passes the recruiter's choice; MCP calls the same actions without one and says so.
describe.skipIf(!runPipelineIntegration)("stage email on a move into an offer stage (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.userId;
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(() => {
    mail.sendPipelineEmails.mockClear();
  });

  const announced = () =>
    mail.sendPipelineEmails.mock.calls.flatMap((call) => call[1] as Array<{ applicationId: string }>).map((email) => email.applicationId);
  const add = async () => (await fx.addApplication({ stageId: fx.stages.interview!.id })).applicationId;
  const move = (applicationId: string, notifyCandidate?: boolean) =>
    moveApplicationStage({
      workspaceId: fx.workspaceId,
      applicationId,
      fromStageId: null,
      toStageId: fx.stages.offer!.id,
      ...(notifyCandidate === undefined ? {} : { notifyCandidate }),
    });
  async function markOfferSent(applicationId: string) {
    const { offerId } = await fx.addAcceptedOffer(applicationId);
    await db.update(offers).set({ status: "sent" }).where(eq(offers.id, offerId));
  }

  it("stays quiet when nobody chose to email", async () => {
    expect((await move(await add())).success).toBe(true);
    expect(announced()).toEqual([]);
  });

  it("emails when the recruiter chose to, in the move or right after it", async () => {
    const chosen = await add();
    expect((await move(chosen, true)).success).toBe(true);
    expect(announced()).toEqual([chosen]);

    mail.sendPipelineEmails.mockClear();
    const later = await add();
    await move(later, false);
    expect(announced()).toEqual([]);
    const result = await emailCandidateStageUpdate({
      workspaceId: fx.workspaceId,
      applicationId: later,
      stageId: fx.stages.offer!.id,
    });
    expect(result.success).toBe(true);
    expect(announced()).toEqual([later]);
  });

  it("emails a bulk move only when every candidate already has their offer", async () => {
    const [withOffer, without, alsoWithOffer] = [await add(), await add(), await add()];
    await markOfferSent(withOffer);
    await markOfferSent(alsoWithOffer);
    const bulk = (applicationIds: string[]) =>
      bulkMoveApplications({
        workspaceId: fx.workspaceId,
        applicationIds,
        toStageId: fx.stages.offer!.id,
        surface: "mcp",
      });

    expect((await bulk([withOffer, without])).success).toBe(true);
    expect(announced()).toEqual([]);

    const third = await add();
    await markOfferSent(third);
    expect((await bulk([alsoWithOffer, third])).success).toBe(true);
    expect(announced().sort()).toEqual([alsoWithOffer, third].sort());
  });
});
