import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import { db, workflowDefinitions, workflowRuns } from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

import { reclaimStalledWorkflowRuns } from "./dispatch";

const TEN_MINUTES_AGO = () => new Date(Date.now() - 10 * 60_000);

describe.skipIf(!runPipelineIntegration)("reclaiming stalled runs (database)", () => {
  let fx: PipelineFixture;
  let workflowId: string;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    const [workflow] = await db
      .insert(workflowDefinitions)
      .values({
        workspaceId: fx.workspaceId,
        name: "Reclaim",
        triggerEvent: "application.created",
        trigger: { event: "application.created" },
        conditions: [],
        actions: [],
        enabled: true,
        createdById: fx.userId,
      })
      .returning({ id: workflowDefinitions.id });
    workflowId = workflow!.id;
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  async function run(values: Partial<typeof workflowRuns.$inferInsert>) {
    const [row] = await db
      .insert(workflowRuns)
      .values({
        workspaceId: fx.workspaceId,
        workflowId,
        triggerEvent: "application.created",
        triggerPayload: {},
        status: "running",
        engineVersion: 1,
        startedAt: TEN_MINUTES_AGO(),
        nextAttemptAt: TEN_MINUTES_AGO(),
        ...values,
      })
      .returning({ id: workflowRuns.id });
    return row!.id;
  }

  const read = async (id: string) =>
    (await db.select().from(workflowRuns).where(eq(workflowRuns.id, id)))[0]!;

  it("leaves an old run that is only waiting for its turn due", async () => {
    // The sweep runs right before the due queue: moving it again would starve it.
    const id = await run({ attemptCount: 1 });
    const before = await read(id);
    await reclaimStalledWorkflowRuns();
    const after = await read(id);
    expect(after.nextAttemptAt).toEqual(before.nextAttemptAt);
    expect(after.status).toBe("running");
    expect(after.error).toBeNull();
  });

  it("queues a run whose worker died, and gives up when its attempts are spent", async () => {
    const crashed = await run({ attemptCount: 1, lockedAt: TEN_MINUTES_AGO(), lockedBy: "gone" });
    const spent = await run({ attemptCount: 3, maxAttempts: 3, lockedAt: TEN_MINUTES_AGO(), lockedBy: "gone" });
    await reclaimStalledWorkflowRuns();
    const queued = await read(crashed);
    expect(queued).toMatchObject({ status: "running", lockedAt: null });
    expect(queued.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    expect((await read(spent)).status).toBe("dead_letter");
  });
});
