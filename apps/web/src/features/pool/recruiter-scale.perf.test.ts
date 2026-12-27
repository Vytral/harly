import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db, member } from "@harly/db";

import { createCandidateScaleSeed } from "@/test-support/candidate-scale-seed";
import type { PipelineFixture } from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "" }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/features/workspaces/context", () => {
  const session = async () => ({
    organization: { id: ctx.workspaceId, name: "Scale", slug: "scale" },
    user: { id: ctx.userId, email: "scale@example.test", name: "Scale", image: null },
    membership: { id: "member", role: "owner" },
    role: "owner",
    roleKey: "owner",
    session: {},
  });
  return { getWorkspaceContext: vi.fn(session), getWorkspaceContextOrNull: vi.fn(async () => null) };
});

const { listDuplicatePairs } = await import("@/features/candidates/duplicate-pairs");
const { memberActor } = await import("@/features/bulk/actor");
const { getPoolFacets, listPoolIds, listPoolPage } = await import("./data");
const { parsePoolFilter } = await import("./url-filters");

const PEOPLE = 200_000;

/**
 * `RUN_RECRUITER_PERF=1`: the talent pool and the duplicates list with 200,000
 * candidates, all of them in the pool. Not part of the normal suites.
 */
describe.skipIf(process.env.RUN_RECRUITER_PERF !== "1")("pool and duplicates at 200,000", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createCandidateScaleSeed({ people: PEOPLE, extra: 0 });
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.userId;
    await db.insert(member).values({ id: `member-${fx.userId}`, organizationId: fx.workspaceId, userId: fx.userId, role: "owner", createdAt: new Date() });
    await db.execute(sql`
      insert into pool_entries (workspace_id, candidate_id, added_by_id, source, added_at)
      select workspace_id, id, ${fx.userId}, (array['applied','imported','sourced','referred'])[1 + n % 4]::pool_entry_source,
        now() - (n / 3) * interval '1 minute'
      from (select id, workspace_id, row_number() over () as n from candidates where workspace_id = ${fx.workspaceId}) c
    `);
    // Real names repeat in groups, not 25,000 times; every 500th phone is a second record.
    await db.execute(sql`
      update candidates set first_name = 'First' || (substring(email from 'person([0-9]+)@')::int % 4000),
        phone = '+34 6' || lpad(case when substring(email from 'person([0-9]+)@')::int % 500 = 1
          then (substring(email from 'person([0-9]+)@')::int - 1) else substring(email from 'person([0-9]+)@')::int end::text, 8, '0')
      where workspace_id = ${fx.workspaceId}
    `);
    await db.execute(sql`analyze`);
  }, 1_200_000);

  afterAll(async () => {
    await fx?.cleanup();
  }, 1_200_000);

  async function time(name: string, read: () => Promise<unknown>) {
    const samples: number[] = [];
    for (let run = 0; run < 12; run += 1) {
      const started = performance.now();
      await read();
      if (run >= 2) samples.push(performance.now() - started);
    }
    samples.sort((a, b) => a - b);
    process.stdout.write(`PERF ${name}: median ${samples[4]!.toFixed(0)} ms, max ${samples.at(-1)!.toFixed(0)} ms\n`);
    return samples.at(-1)!;
  }

  it("measures the reads, without and with the requested index", async () => {
    const poolOf = (query = "") => () => listPoolPage(parsePoolFilter(new URLSearchParams(query)));
    const actor = (await memberActor(fx.workspaceId, fx.userId))!;
    const measure = async (label: string) => {
      await time(`${label} pool`, poolOf());
      await time(`${label} pool tag filter`, poolOf("tag=priority"));
      await time(`${label} pool search`, poolOf("q=person199"));
      await time(`${label} pool consent none`, poolOf("consent=none"));
      await time(`${label} pool facets`, () => getPoolFacets());
      await time(`${label} pool select all (10,001 ids)`, () => listPoolIds(actor, parsePoolFilter({}), 10_001));
      let cursor: string | undefined;
      for (let page = 0; page < 20; page += 1) {
        cursor = (await listPoolPage(parsePoolFilter({}), { cursor, limit: 500 })).nextCursor ?? undefined;
      }
      await time(`${label} pool after 10,000 rows`, () => listPoolPage(parsePoolFilter({}), { cursor }));
    };
    await measure("no index");
    await time("duplicates", () => listDuplicatePairs());
    const found = await listDuplicatePairs();
    expect(found.pairs.length).toBeGreaterThan(50);
    await db.execute(sql`create index rec10_pool_keyset on pool_entries (workspace_id, added_at desc, id desc) where removed_at is null`);
    await db.execute(sql`analyze pool_entries`);
    try {
      await measure("with index");
    } finally {
      await db.execute(sql`drop index rec10_pool_keyset`);
    }
  }, 1_200_000);
});
