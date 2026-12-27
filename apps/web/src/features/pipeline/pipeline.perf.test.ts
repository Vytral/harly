import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { asc, desc, eq } from "drizzle-orm";

import { applications, db } from "@harly/db";

import { getPipelineData } from "@/features/pipeline/data";
import { loadPipelinePage, type PipelinePage } from "@/features/pipeline/pages";
import { ALL_STAGES } from "@/features/pipeline/paging";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { createCandidateScaleSeed } from "@/test-support/candidate-scale-seed";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));

vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: ctx.workspaceId, name: "Scale", slug: "scale" },
    user: { id: ctx.userId, email: "scale@example.test", name: "Scale", image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  })),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));

/**
 * `RUN_PIPELINE_PERF=1`: times a job of 8,000 applications inside 50,000
 * candidates, and prints the plans with `PIPELINE_PERF_PLANS=1`. Not part of
 * the normal suites.
 */
describe.skipIf(process.env.RUN_PIPELINE_PERF !== "1")("pipeline at 8k applications", () => {
  let fx: Awaited<ReturnType<typeof createCandidateScaleSeed>>;
  let jobId: string;

  beforeAll(async () => {
    fx = await createCandidateScaleSeed();
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.userId;
    jobId = fx.jobIds[0]!;
  }, 600_000);

  afterAll(async () => {
    await fx?.cleanup();
  }, 600_000);

  async function time(name: string, read: () => Promise<unknown>) {
    const samples: number[] = [];
    let bytes = 0;
    for (let run = 0; run < 23; run += 1) {
      const started = performance.now();
      const result = await read();
      if (run >= 3) samples.push(performance.now() - started);
      bytes = JSON.stringify(result).length;
    }
    samples.sort((a, b) => a - b);
    const p95 = samples[Math.ceil(samples.length * 0.95) - 1]!;
    process.stdout.write(
      `PERF ${name}: median ${samples[10]!.toFixed(0)} ms, p95 ${p95.toFixed(0)} ms, ${(bytes / 1024).toFixed(0)} KiB\n`,
    );
    if (process.env.PIPELINE_PERF_PLANS === "1") await plans(name, read);
    return p95;
  }

  /** EXPLAIN ANALYZE of every statement one read sends. */
  async function plans(name: string, read: () => Promise<unknown>) {
    const client = (db as unknown as { $client: { unsafe: (query: string, params?: unknown[]) => never } }).$client;
    const original = client.unsafe.bind(client);
    const sent: [string, unknown[]][] = [];
    client.unsafe = ((query: string, params: unknown[] = []) => {
      sent.push([query, params]);
      return original(query, params);
    }) as typeof client.unsafe;
    try {
      await read();
    } finally {
      client.unsafe = original as typeof client.unsafe;
    }
    process.stdout.write(`PLAN ${name}: ${sent.length} statements\n`);
    for (const [query, params] of sent) {
      const rows = await (original(`explain (analyze, buffers) ${query}`, params) as unknown as Promise<Record<string, string>[]>);
      process.stdout.write(`PLAN ${name}\n${query.slice(0, 200)}\n${rows.map((row) => row["QUERY PLAN"]).join("\n")}\n\n`);
    }
  }

  it("answers the first load and load more under 250 ms at p95", async () => {
    const actor = await resolveSearchActor();
    const [busiest] = await db
      .select({ stageId: applications.currentStageId })
      .from(applications)
      .where(eq(applications.jobId, jobId))
      .orderBy(asc(applications.currentStageId), desc(applications.id))
      .limit(1);
    const stageId = busiest!.stageId;

    // Twenty pages down one column and down the whole list.
    let stageCursor: string | null = null;
    let listCursor: string | null = null;
    for (let index = 0; index < 20; index += 1) {
      const page: PipelinePage = await loadPipelinePage(actor, jobId, {}, [
        { key: stageId, limit: 50, cursor: stageCursor },
        { key: ALL_STAGES, limit: 50, cursor: listCursor },
      ]);
      stageCursor = page.cursors[stageId]!;
      listCursor = page.cursors[ALL_STAGES]!;
    }

    const results: Record<string, number> = {};
    results.board = await time("first board load", () => getPipelineData(jobId));
    results.list = await time("first list load", () => getPipelineData(jobId, { view: "list" }));
    results.stageMore = await time("load more (column, after 1,000)", () =>
      loadPipelinePage(actor, jobId, {}, [{ key: stageId, limit: 50, cursor: stageCursor }]),
    );
    results.listMore = await time("load more (list, after 1,000)", () =>
      loadPipelinePage(actor, jobId, {}, [{ key: ALL_STAGES, limit: 50, cursor: listCursor }]),
    );
    results.filtered = await time("board, filtered", () =>
      getPipelineData(jobId, { search: { status: "active", source: "referral" } }),
    );
    results.search = await time("board, text search", () => getPipelineData(jobId, { search: { q: "person49" } }));
    results.stalled = await time("board, no movement", () => getPipelineData(jobId, { search: { stalled: "1" } }));
    for (const name of ["board", "list", "stageMore", "listMore"]) {
      expect(results[name], name).toBeLessThan(250);
    }
  }, 600_000);
});
