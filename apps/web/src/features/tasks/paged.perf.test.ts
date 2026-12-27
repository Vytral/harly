import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

import { customRoles, db, jobHiringTeam } from "@harly/db";

import { getPoolFacets, listPoolPage } from "@/features/pool/data";
import { parsePoolFilter } from "@/features/pool/url-filters";
import { createCandidateScaleSeed } from "@/test-support/candidate-scale-seed";
import { addMember, removeUsers } from "@/test-support/member-fixture";

import { getTaskSummary, listTaskGroups, loadTaskGroup } from "./paged";
import { parseTaskFilters } from "./url-filters";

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
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

/**
 * `RUN_VIEWS_PERF=1`: times the task list and the talent pool on 50,000 tasks
 * and 10,000 pool entries, and prints the plans with `VIEWS_PERF_PLANS=1`.
 */
describe.skipIf(process.env.RUN_VIEWS_PERF !== "1")("tasks and pool at volume", () => {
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
      permissions: ["candidates:view", "tasks:read"],
      scope: { jobAccess: "assigned", departments: [], regions: [] },
    });
    await db.insert(jobHiringTeam).values(
      fx.jobIds.slice(0, 2).map((jobId) => ({ workspaceId: fx.workspaceId, jobId, userId: scopedUser, role: "recruiter" as const })),
    );
    await db.execute(sql`
      insert into tasks (workspace_id, title, owner_id, created_by_id, status, priority, due_date, candidate_id, application_id, job_id, kind, created_at)
      select a.workspace_id, 'Task ' || n, ${fx.userId}, ${fx.userId},
        (array['pending','pending','in_progress','completed','canceled'])[1 + n % 5],
        (array['low','medium','high','urgent'])[1 + n % 4],
        case when n % 7 = 0 then null else date_trunc('day', now()) + ((n % 60) - 30) * interval '1 day' end,
        a.candidate_id, a.id, a.job_id, case when n % 10 = 0 then 'follow_up' end,
        now() - n * interval '1 minute'
      from (select *, row_number() over () as n from applications where workspace_id = ${fx.workspaceId} limit 50000) a
    `);
    await db.execute(sql`
      insert into pool_entries (workspace_id, candidate_id, added_by_id, source, added_at)
      select workspace_id, id, ${fx.userId}, (array['applied','imported','sourced','referred'])[1 + n % 4]::pool_entry_source,
        now() - n * interval '1 minute'
      from (select id, workspace_id, row_number() over () as n from candidates where workspace_id = ${fx.workspaceId} limit 10000) c
    `);
    await db.execute(sql`analyze tasks`);
    await db.execute(sql`analyze pool_entries`);
  }, 600_000);

  afterAll(async () => {
    await fx?.cleanup();
    if (scopedUser) await removeUsers([scopedUser]);
  }, 600_000);

  /** EXPLAIN ANALYZE of every statement one read sends. */
  async function plans(name: string, read: () => Promise<unknown>) {
    type Sql = { unsafe: (query: string, params?: unknown[]) => Promise<Record<string, string>[]> };
    const client = (db as unknown as { $client: Sql & { begin: <T>(work: (sql: Sql) => Promise<T>) => Promise<T> } }).$client;
    const original = client.unsafe;
    const begin = client.begin;
    const sent: [string, unknown[]][] = [];
    client.unsafe = (query, params = []) => {
      sent.push([query, params]);
      return original.call(client, query, params);
    };
    // The scoped reads run in a transaction (to turn JIT off): capture those too.
    client.begin = (work) => work(client);
    try {
      await read();
    } finally {
      client.unsafe = original;
      client.begin = begin;
    }
    const reads = sent.filter(([query]) => /^\s*(select|with)/i.test(query));
    process.stdout.write(`PERF ${name}: ${reads.length} statements\n`);
    if (process.env.VIEWS_PERF_PLANS !== "1") return;
    for (const [query, params] of reads) {
      const rows = await client.begin(async (tx) => {
        await tx.unsafe("set local jit = off");
        return tx.unsafe(`explain (analyze, buffers) ${query}`, params);
      });
      process.stdout.write(`PLAN ${name}\n${query.slice(0, 200)}\n${rows.map((row) => row["QUERY PLAN"]).join("\n")}\n\n`);
    }
  }

  async function time(name: string, read: () => Promise<unknown>) {
    const samples: number[] = [];
    for (let run = 0; run < 23; run += 1) {
      const started = performance.now();
      await read();
      if (run >= 3) samples.push(performance.now() - started);
    }
    samples.sort((a, b) => a - b);
    const p95 = samples[Math.ceil(samples.length * 0.95) - 1]!;
    process.stdout.write(`PERF ${name}: median ${samples[10]!.toFixed(0)} ms, p95 ${p95.toFixed(0)} ms\n`);
    await plans(name, read);
    return p95;
  }

  it("answers each screen read under 250 ms at p95", async () => {
    const tasksOf = (query = "", layout: "list" | "board" = "list") => () =>
      listTaskGroups(parseTaskFilters(new URLSearchParams(query)), { layout });
    const poolOf = (query = "") => () => listPoolPage(parsePoolFilter(new URLSearchParams(query)));
    const results: Record<string, number> = {};
    for (const [who, roleKey] of [["owner", "owner"], ["scoped", "scale_scoped"]] as const) {
      ctx.roleKey = roleKey;
      ctx.userId = who === "owner" ? fx.userId : scopedUser;
      results[`${who} task list`] = await time(`${who} task list`, tasksOf());
      results[`${who} task board`] = await time(`${who} task board`, tasksOf("", "board"));
      results[`${who} task filters`] = await time(`${who} task filters`, tasksOf("owner=me&due=overdue,today&priority=urgent"));
      results[`${who} task search`] = await time(`${who} task search`, tasksOf("q=Task 4999"));
      results[`${who} task summary`] = await time(`${who} task summary`, () => getTaskSummary());
      const [first] = await tasksOf()();
      results[`${who} task next page`] = await time(`${who} task next page`, () =>
        loadTaskGroup(parseTaskFilters(new URLSearchParams()), { layout: "list", group: first!.key, cursor: first!.nextCursor! }),
      );
      results[`${who} pool`] = await time(`${who} pool`, poolOf());
      results[`${who} pool filtered`] = await time(`${who} pool filtered`, poolOf("source=sourced&q=ada"));
      results[`${who} pool facets`] = await time(`${who} pool facets`, () => getPoolFacets());
    }
    ctx.roleKey = "owner";
    ctx.userId = fx.userId;
    let cursor: string | undefined;
    for (let page = 0; page < 15; page += 1) {
      cursor = (await listPoolPage(parsePoolFilter({}), { cursor, limit: 500 })).nextCursor ?? undefined;
    }
    results.poolDeep = await time("pool after 7,500 rows", () => listPoolPage(parsePoolFilter({}), { cursor }));
    for (const [name, p95] of Object.entries(results)) expect(p95, name).toBeLessThan(250);
  }, 600_000);
});
