import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { ApiError } from "@harly/api";
import { db, jobStages, offers } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));
vi.mock("@/server/webhooks/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/webhooks/emit")>()),
  emitWebhookEvent: vi.fn(async () => undefined),
}));

import { createOfferForApi } from "./service";

const TERMS = {
  title: "Platform Engineer",
  salaryAmount: null,
  currency: null,
  salaryPeriod: null,
  equity: null,
  startDate: null,
  expiresAt: null,
  notes: null,
};

describe.skipIf(!runPipelineIntegration)("offer creation gate (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  async function create(applicationId: string) {
    return createOfferForApi({
      workspaceId: fx.workspaceId,
      actorUserId: fx.userId,
      applicationId,
      values: TERMS,
    }).catch((error: unknown) => error);
  }

  async function offerCount(applicationId: string) {
    const rows = await db.select({ id: offers.id }).from(offers).where(eq(offers.applicationId, applicationId));
    return rows.length;
  }

  /** A custom-kind stage inserted right after `after` (later stages shift by one). */
  async function customStageAfter(after: "interview" | "offer") {
    const stages = await db.select().from(jobStages).where(eq(jobStages.jobId, fx.jobId));
    // Read the current order: an earlier insert may have shifted it.
    const anchor = stages.find((stage) => stage.id === fx.stages[after]!.id)!;
    for (const stage of stages.filter((s) => s.order > anchor.order).sort((a, b) => b.order - a.order)) {
      await db.update(jobStages).set({ order: stage.order + 1 }).where(eq(jobStages.id, stage.id));
    }
    const [custom] = await db
      .insert(jobStages)
      .values({
        workspaceId: fx.workspaceId,
        jobId: fx.jobId,
        name: `Custom after ${after} ${randomUUID().slice(0, 4)}`,
        color: "#EEEEEE",
        kind: "custom",
        order: anchor.order + 1,
      })
      .returning();
    return custom!;
  }

  it.each(["applied", "screening", "interview"] as const)(
    "refuses an offer at the %s stage with offer_stage_required",
    async (kind) => {
      const { applicationId } = await fx.addApplication({ stageId: fx.stages[kind]!.id });
      const error = await create(applicationId);
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ code: "conflict", details: { code: "offer_stage_required" } });
      expect(await offerCount(applicationId)).toBe(0);
    },
  );

  it("creates a draft at the Offer stage, then refuses a second open offer", async () => {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.offer!.id });
    const created = await create(applicationId);
    expect(created).toMatchObject({ status: "draft", applicationId });
    const second = await create(applicationId);
    expect(second).toMatchObject({ code: "conflict", details: { code: "offer_already_open" } });
    expect(await offerCount(applicationId)).toBe(1);
  });

  it("refuses a closed application with application_not_active", async () => {
    const { applicationId } = await fx.addApplication({
      stageId: fx.stages.rejected!.id,
      status: "rejected",
    });
    expect(await create(applicationId)).toMatchObject({
      code: "conflict",
      details: { code: "application_not_active" },
    });
  });

  it("gates a custom stage like the nearest non-custom stage before it", async () => {
    const afterInterview = await customStageAfter("interview");
    const early = await fx.addApplication({ stageId: afterInterview.id });
    expect(await create(early.applicationId)).toMatchObject({
      details: { code: "offer_stage_required" },
    });

    const afterOffer = await customStageAfter("offer");
    const late = await fx.addApplication({ stageId: afterOffer.id });
    expect(await create(late.applicationId)).toMatchObject({ status: "draft" });
  });
});
