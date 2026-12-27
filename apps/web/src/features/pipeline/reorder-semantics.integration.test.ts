import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { asc, desc, eq, inArray } from "drizzle-orm";

import { applications, db } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/features/pipeline/emails", () => ({
  sendPipelineEmails: vi.fn(async () => ({ queued: 0, sent: 0, failed: 0 })),
}));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));

import { transitionApplications } from "@/features/applications/transitions";

/**
 * How the transition core orders a column, as it was before the board was
 * paged. The paged board relies on the first two and must not use the third.
 */
describe.skipIf(!runPipelineIntegration)("pipeline order semantics of the core (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  async function read(stageId: string) {
    return db
      .select({ id: applications.id, order: applications.pipelineOrder })
      .from(applications)
      .where(eq(applications.currentStageId, stageId))
      .orderBy(asc(applications.pipelineOrder), desc(applications.appliedAt), asc(applications.id));
  }

  const move = (ids: string[], toStageId: string, orderedApplicationIds?: string[]) =>
    transitionApplications({
      workspaceId: fx.workspaceId,
      actor: allowAllActor(fx.userId),
      applicationIds: ids,
      transition: { kind: "move", toStageId, ...(orderedApplicationIds ? { orderedApplicationIds } : {}) },
    });

  async function fresh() {
    const job = await fx.addJob();
    return { from: job.stages.applied!.id, to: job.stages.screening!.id, jobId: job.jobId };
  }

  async function seed(stageId: string, jobId: string, count: number) {
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const { applicationId } = await fx.addApplication({ stageId, jobId });
      await db
        .update(applications)
        .set({ pipelineOrder: index + 1 })
        .where(eq(applications.id, applicationId));
      ids.push(applicationId);
    }
    return ids;
  }

  it("appends a moved card after the last card of the destination", async () => {
    const { from, to, jobId } = await fresh();
    const [a] = await seed(from, jobId, 1);
    const there = await seed(to, jobId, 3);
    await move([a!], to);
    expect((await read(to)).map((row) => row.id)).toEqual([...there, a]);
  });

  it("appends a bulk move after the destination, keeping the others untouched", async () => {
    const { from, to, jobId } = await fresh();
    const moved = await seed(from, jobId, 3);
    const there = await seed(to, jobId, 2);
    await move([moved[2]!, moved[0]!], to);
    const rows = await read(to);
    expect(rows.map((row) => row.id).slice(0, 2)).toEqual(there);
    expect(rows.slice(0, 2).map((row) => row.order)).toEqual([1, 2]);
    expect(rows.slice(2).map((row) => row.order)).toEqual([3, 4]);
    // Among themselves: by application id, not by their old order or the selection order.
    expect(rows.slice(2).map((row) => row.id)).toEqual([moved[0]!, moved[2]!].sort());
  });

  it("renumbers only the listed ids, so a partial list reshuffles unlisted cards", async () => {
    const { to, jobId } = await fresh();
    const ids = await seed(to, jobId, 5);
    // Only the first two were on screen: swap them and say nothing about the rest.
    await move([ids[1]!], to, [ids[1]!, ids[0]!]);
    expect((await read(to)).map((row) => row.id)).toEqual([ids[1], ids[0], ids[2], ids[3], ids[4]]);
    // Moving the last listed card to a list of two leaves it at position 2,
    // above cards that were before it.
    await move([ids[4]!], to, [ids[1]!, ids[4]!]);
    const rows = await read(to);
    expect(rows.find((row) => row.id === ids[4])?.order).toBe(2);
    expect(rows.findIndex((row) => row.id === ids[4])).toBeLessThan(rows.findIndex((row) => row.id === ids[2]));
  });

  it("ignores listed ids that are not in the destination stage", async () => {
    const { from, to, jobId } = await fresh();
    const [outside] = await seed(from, jobId, 1);
    const there = await seed(to, jobId, 2);
    await move([there[1]!], to, [there[1]!, outside!, there[0]!]);
    expect((await read(to)).map((row) => row.id)).toEqual([there[1], there[0]]);
    const [other] = await db
      .select({ stageId: applications.currentStageId, order: applications.pipelineOrder })
      .from(applications)
      .where(inArray(applications.id, [outside!]));
    expect(other).toEqual({ stageId: from, order: 1 });
  });
});
