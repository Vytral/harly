import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

import { customRoles, db, jobHiringTeam } from "@harly/db";

import { listCandidateDirectoryPage } from "@/features/candidates/data";
import { createCandidateScaleSeed } from "@/test-support/candidate-scale-seed";
import { addMember, removeUsers } from "@/test-support/member-fixture";
import { backfillCandidateActivity } from "./backfill";
import type { CandidateFilter } from "./candidate-filter";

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
 * `RUN_FILTER_PERF=1`: times the directory on 50,000 candidates, and prints the
 * plans with `FILTER_PERF_PLANS=1`. Not part of the normal suites.
 */
describe.skipIf(process.env.RUN_FILTER_PERF !== "1")("directory at 50k candidates", () => {
  let fx: Awaited<ReturnType<typeof createCandidateScaleSeed>>;
  let scopedUser: string;

  beforeAll(async () => {
    fx = await createCandidateScaleSeed();
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.userId;
    scopedUser = await addMember(fx.workspaceId, "scale_scoped", "scoped");
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: "scale_scoped",
      name: "Scoped",
      permissions: ["candidates:view"],
      scope: { jobAccess: "assigned", departments: [], regions: [] },
    });
    await db.insert(jobHiringTeam).values(
      fx.jobIds.slice(0, 2).map((jobId) => ({ workspaceId: fx.workspaceId, jobId, userId: scopedUser, role: "recruiter" as const })),
    );
  }, 600_000);

  afterAll(async () => {
    await fx?.cleanup();
    if (scopedUser) await removeUsers([scopedUser]);
  }, 600_000);

  async function time(name: string, filter: CandidateFilter, cursor?: string | null) {
    const samples: number[] = [];
    for (let run = 0; run < 23; run += 1) {
      const started = performance.now();
      await listCandidateDirectoryPage({ filter, cursor });
      if (run >= 3) samples.push(performance.now() - started);
    }
    samples.sort((a, b) => a - b);
    const p95 = samples[Math.ceil(samples.length * 0.95) - 1]!;
    process.stdout.write(`PERF ${name}: median ${samples[10]!.toFixed(0)} ms, p95 ${p95.toFixed(0)} ms\n`);
    if (process.env.FILTER_PERF_PLANS === "1") await plans(name, filter, cursor);
    return p95;
  }

  /** EXPLAIN ANALYZE of every statement one screen read sends. */
  async function plans(name: string, filter: CandidateFilter, cursor?: string | null) {
    const client = (db as unknown as { $client: { unsafe: (query: string, params?: unknown[]) => never } }).$client;
    const original = client.unsafe.bind(client);
    const sent: [string, unknown[]][] = [];
    client.unsafe = ((query: string, params: unknown[] = []) => {
      sent.push([query, params]);
      return original(query, params);
    }) as typeof client.unsafe;
    try {
      await listCandidateDirectoryPage({ filter, cursor });
    } finally {
      client.unsafe = original as typeof client.unsafe;
    }
    for (const [query, params] of sent) {
      const rows = (await (original(`explain (analyze, buffers) ${query}`, params) as unknown as Promise<Record<string, string>[]>));
      const text = rows.map((row) => row["QUERY PLAN"]).join("\n");
      process.stdout.write(`PLAN ${name}\n${query.slice(0, 160)}\n${text}\n\n`);
    }
  }

  it("answers each screen read under 200 ms at p95", async () => {
    const results: Record<string, number> = {};
    ctx.roleKey = "owner";
    ctx.userId = fx.userId;
    results.defaultList = await time("default list", {});
    let cursor: string | null = null;
    for (let page = 0; page < 40; page += 1) {
      cursor = (await listCandidateDirectoryPage({ filter: {}, cursor, limit: 500 })).nextCursor;
    }
    results.deepPage = await time("deep page (after 20,000 rows)", {}, cursor);
    results.threeFilters = await time("three filters", { role: ["Scale job 3"], status: ["active"], source: ["referral"] });
    results.search = await time("text search, few matches", { q: "person4999" });
    results.searchMany = await time("text search, many matches", { q: "ada" });
    ctx.roleKey = "scale_scoped";
    ctx.userId = scopedUser;
    results.scoped = await time("scoped member, default list", {});
    results.scopedSearch = await time("scoped member, text search", { q: "person4999" });
    for (const [name, p95] of Object.entries(results)) expect(p95, name).toBeLessThan(200);

    // Right after an upgrade, before the backfill has run. Reported, not held to the target.
    ctx.roleKey = "owner";
    ctx.userId = fx.userId;
    await db.execute(sql`update candidates set last_activity_at = null where workspace_id = ${fx.workspaceId}`);
    await db.execute(sql`analyze candidates`);
    await time("default list, nothing backfilled", {});
    const started = performance.now();
    let filled = 0;
    let runs = 0;
    for (let batch = await backfillCandidateActivity(); batch > 0; batch = await backfillCandidateActivity()) {
      filled += batch;
      runs += 1;
    }
    process.stdout.write(`PERF backfill: ${filled} rows in ${runs} cron runs, ${(performance.now() - started).toFixed(0)} ms in all\n`);
  }, 600_000);
});
