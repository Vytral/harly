import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

import { db, member, workflowDefinitions, workflowRuns } from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

import { countAttention } from "./activity/data";
import { retryRun } from "./activity/retry";
import { dispatchDueWorkflowRuns, reclaimStalledWorkflowRuns } from "./dispatch";
import { evaluateWorkflowHealth } from "./runtime/health";

describe.skipIf(!runPipelineIntegration)("legacy runs left behind by an earlier release (database)", () => {
  let fx: PipelineFixture;
  let workflowId: string;
  let candidateId: string;
  const actions = [{ type: "add_note", config: { body: "Still interested?" }, continueOnError: false }];

  const rows = async (query: ReturnType<typeof sql>) => (await db.execute(query)) as unknown as Array<Record<string, number>>;
  const notes = async () =>
    (await rows(sql`select count(*)::int as n from candidate_notes where workspace_id = ${fx.workspaceId}`))[0]!.n;

  /** `count` runs as 0.6 left them: due, held by nobody, begun `from` hours ago and every `step` minutes before. */
  async function backlog(count: number, fromHours: number, stepMinutes: number, extra: { locked?: boolean; cancel?: boolean } = {}) {
    await db.execute(sql`
      insert into workflow_runs (workspace_id, workflow_id, trigger_event, trigger_payload, definition_snapshot, status,
        engine_version, started_at, next_attempt_at, locked_at, locked_by, cancel_requested_at, attempt_count)
      select ${fx.workspaceId}, ${workflowId}, 'application.created',
        ${JSON.stringify({ candidate: { id: candidateId } })}::jsonb,
        ${JSON.stringify({ trigger: { event: "application.created" }, conditions: [], actions, createdById: fx.userId })}::jsonb,
        'running', 1,
        now() - make_interval(hours => ${fromHours}) - make_interval(mins => g * ${stepMinutes}),
        now() - interval '1 minute',
        case when ${Boolean(extra.locked)} then now() end, case when ${Boolean(extra.locked)} then 'worker' end,
        case when ${Boolean(extra.cancel)} then now() end, 1
      from generate_series(1, ${count}) g`);
  }

  const states = async () =>
    rows(sql`select status, error, count(*)::int as n,
      count(*) filter (where started_at < now() - interval '72 hours')::int as old
      from workflow_runs where workspace_id = ${fx.workspaceId} group by 1, 2 order by 1, 2`);

  beforeAll(async () => {
    fx = await createPipelineFixture();
    await db.insert(member).values({
      id: `member-${fx.userId}`,
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "owner",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    ({ candidateId } = await fx.addApplication({ stageId: fx.stages.applied!.id }));
    const [workflow] = await db
      .insert(workflowDefinitions)
      .values({
        workspaceId: fx.workspaceId,
        name: "Old follow up",
        triggerEvent: "application.created",
        trigger: { event: "application.created" },
        conditions: [],
        actions,
        enabled: true,
        createdById: fx.userId,
        maxRunsPerMinute: 100_000,
      })
      .returning({ id: workflowDefinitions.id });
    workflowId = workflow!.id;
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  const cron = async () => {
    await reclaimStalledWorkflowRuns();
    await dispatchDueWorkflowRuns(50);
  };

  it("ends the old ones without doing anything, and still finishes the recent ones", async () => {
    // 4,990 from 73 hours to about 90 days old, and 10 from the last day.
    await backlog(4_990, 73, 25);
    await backlog(10, 1, 60);
    await backlog(1, 200, 0, { locked: true });
    await backlog(1, 201, 0, { cancel: true });

    await cron();

    expect(await notes()).toBe(10);
    expect(await states()).toEqual([
      { status: "running", error: null, n: 1, old: 1 },
      { status: "succeeded", error: null, n: 10, old: 0 },
      { status: "failed", error: "RUN_EXPIRED", n: 4_990, old: 4_990 },
      { status: "cancelled", error: null, n: 1, old: 1 },
    ].sort((a, b) => ["running", "succeeded", "failed", "dead_letter", "cancelled"].indexOf(a.status) - ["running", "succeeded", "failed", "dead_letter", "cancelled"].indexOf(b.status)));

    const actor = { workspaceId: fx.workspaceId, userId: fx.userId, permissions: ["automations:manage" as const], scope: { jobAccess: "all" as const, departments: [], regions: [] } };
    expect(await countAttention(actor)).toBeGreaterThanOrEqual(100);
    // Old news is not announced as an automation that keeps failing.
    expect(await evaluateWorkflowHealth(fx.workspaceId, workflowId)).toBe(false);

    // A second tick changes nothing.
    await cron();
    expect(await notes()).toBe(10);
  }, 120_000);

  it("runs one of them when a person retries it", async () => {
    // The oldest, about 90 days: its duration in milliseconds does not fit the column.
    const [old] = (await db.execute(
      sql`select id from workflow_runs where workspace_id = ${fx.workspaceId} and error = 'RUN_EXPIRED' order by started_at limit 1`,
    )) as unknown as Array<{ id: string }>;
    const actor = { workspaceId: fx.workspaceId, userId: fx.userId, permissions: ["automations:manage" as const], scope: { jobAccess: "all" as const, departments: [], regions: [] } };
    const before = await notes();
    await retryRun(actor, { runId: old!.id });
    // One tick takes 50 runs of the whole database, which other test files fill
    // too, and their job may be the one that runs this.
    await vi.waitFor(async () => {
      await cron();
      const [run] = await db.select().from(workflowRuns).where(sql`id = ${old!.id}`);
      expect(run!.status).toBe("succeeded");
    }, { timeout: 5_000 });
    expect(await notes()).toBe(before + 1);
    const [finished] = await db.select().from(workflowRuns).where(sql`id = ${old!.id}`);
    expect(finished).toMatchObject({ lockedBy: null, durationMs: 2_147_483_647 });
  });
});
