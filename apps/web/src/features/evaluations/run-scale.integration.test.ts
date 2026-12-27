/** 5,000 applications with the fake model. Set RUN_EVALUATION_SCALE=1. */
import { afterAll, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ workspaceId: "", userId: "" }));

vi.mock("server-only", () => ({}));
vi.mock("@/features/workspaces/permissions-server", () => {
  const context = async () => ({
    organization: { id: state.workspaceId },
    user: { id: state.userId, email: "a@example.test" },
  });
  return { requireJobPermission: context, can: async () => true };
});
vi.mock("@/lib/ai/config", async () => {
  const fixture = await import("@/test-support/evaluation-fixture");
  return { getWorkspaceAiConfig: async () => fixture.FAKE_AI_CONFIG };
});
vi.mock("@/lib/ai/registry", async () => {
  const fixture = await import("@/test-support/evaluation-fixture");
  return { getModel: () => fixture.fakeLanguageModel() };
});
vi.mock("@/lib/resume/load-resume-text", async () => {
  const fixture = await import("@/test-support/evaluation-fixture");
  return { loadResumeDocument: async () => ({ text: fixture.RESUME_TEXT, document: null }) };
});

import { eq, sql } from "drizzle-orm";
import { db, organization, workspaceSettings } from "@harly/db";

import { processEvaluationRuns } from "@/features/evaluations/run-worker";
import { estimateRun, listRunProblems, listRuns, startRun } from "@/features/evaluations/runs";
import { createEvaluationFixture, fakeModel, verdictAnswer } from "@/test-support/evaluation-fixture";
import { addMember } from "@/test-support/member-fixture";

const scale = process.env.RUN_EVALUATION_SCALE === "1" ? describe : describe.skip;
const PEOPLE = 5_000;

scale("a run of 5,000 applications", () => {
  afterAll(async () => {
    await db.delete(organization).where(eq(organization.id, state.workspaceId));
  });

  it("estimates, starts, claims under a limit and finishes", async () => {
    const fixture = await createEvaluationFixture();
    state.workspaceId = fixture.workspaceId;
    state.userId = await addMember(fixture.workspaceId, "owner", "scale");
    await fixture.publishRubric([{ key: "python", label: "Python" }]);
    await db.execute(sql`
      with people as (
        insert into candidates (workspace_id, first_name, last_name, email, headline)
        select ${fixture.workspaceId}, 'Sam', 'Sample ' || i, 'scale-' || i || '-' || ${fixture.jobId} || '@example.test', 'Backend engineer'
        from generate_series(1, ${PEOPLE}) i
        returning id
      )
      insert into applications (workspace_id, job_id, candidate_id, current_stage_id, status, applied_at)
      select ${fixture.workspaceId}, ${fixture.jobId}::uuid, id, ${fixture.stages.applied!.id}::uuid, 'active', now() from people
    `);
    await db
      .update(workspaceSettings)
      .set({ aiMonthlyTokenLimit: 100_000_000, aiConcurrency: 8 })
      .where(eq(workspaceSettings.organizationId, fixture.workspaceId));
    // As autovacuum would after a bulk load.
    await db.execute(sql`analyze candidates, applications`);
    fakeModel.respond = verdictAnswer({ python: { status: "met", quote: "Built Python services handling payments" } });

    const times: Record<string, number> = {};
    async function timed<T>(name: string, work: () => Promise<T>) {
      const from = performance.now();
      const result = await work();
      times[name] = Math.round(performance.now() - from);
      return result;
    }
    await timed("estimateMs", () => estimateRun(fixture.jobId));
    expect(await timed("startMs", () => startRun(fixture.jobId))).toMatchObject({ ok: true, total: PEOPLE });
    let ticks = 0;
    await timed("allMs", async () => {
      for (;;) {
        const tick = await processEvaluationRuns({ workerId: `scale-${ticks++}`, maxItems: 500 });
        if (tick.claimed === 0) break;
      }
    });
    const [run] = (await timed("listMs", () => listRuns(fixture.jobId)) as { runs: Array<{ id: string }> }).runs;
    await timed("problemsMs", () => listRunProblems(run!.id));
    expect(await listRuns(fixture.jobId)).toMatchObject({ runs: [{ status: "completed", counts: { done: PEOPLE } }] });
    process.stdout.write(`SCALE ${JSON.stringify({ ...times, ticks, perItemMs: times.allMs! / PEOPLE })}\n`);
  }, 1_200_000);
});
