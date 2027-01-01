import { randomUUID } from "node:crypto";

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const storageDelete = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({ storage: { delete: storageDelete } }));
vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: vi.fn() }));
vi.mock("@/features/jobs/member-access", () => ({
  getActiveMemberPolicy: async () => ({
    permissions: ["candidates:edit", "candidates:delete"],
    scope: { jobAccess: "all", departments: [], regions: [] },
  }),
}));

import { mergeCandidates } from "../merge";
import { permanentlyDeleteCandidate } from "../data";
import { anonymizeCandidateForRetention } from "../retention";
import { findCandidatePayloads } from "../retention-copies";
import { buildCandidateDataExport } from "../../privacy/candidate-export";
import { seedCandidate, seedDismissal, DATABASE_TABLES, type SeededCandidate } from "./seed.test.fixtures";

type Row = Record<string, unknown>;

async function primaryKeys(): Promise<Map<string, string[]>> {
  const rows = (await db.execute(sql`
    select c.conrelid::regclass::text as "table", a.attname as "column"
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
    where c.contype = 'p' and c.connamespace = 'public'::regnamespace
  `)) as unknown as Array<{ table: string; column: string }>;
  const keys = new Map<string, string[]>();
  for (const row of rows) {
    const table = row.table.replaceAll('"', "");
    keys.set(table, [...(keys.get(table) ?? []), row.column].sort());
  }
  return keys;
}

async function dump(): Promise<Map<string, Map<string, Row>>> {
  const keys = await primaryKeys();
  const tables = (await db.execute(DATABASE_TABLES)) as unknown as Array<{ table: string }>;
  const out = new Map<string, Map<string, Row>>();
  for (const { table } of tables) {
    const rows = (await db.execute(sql`
      select to_jsonb(r) as "row" from ${sql.identifier(table)} r
    `)) as unknown as Array<{ row: Row }>;
    const pk = keys.get(table);
    out.set(
      table,
      new Map(rows.map(({ row }) => [JSON.stringify(pk ? pk.map((column) => row[column]) : row), row])),
    );
  }
  return out;
}

/** Replaces what changes from one run to the next. */
function normaliser(fx: PipelineFixture, seeded: Record<string, SeededCandidate>) {
  const names = new Map<string, string>([
    [fx.workspaceId, "WS"],
    [fx.userId, "USER"],
    [fx.jobId, "JOB"],
    ...Object.entries(fx.stages).map(([kind, stage]) => [stage!.id, `STAGE_${kind}`] as [string, string]),
  ]);
  for (const [label, candidate] of Object.entries(seeded)) {
    names.set(candidate.word, `${label}word`);
    for (const [name, value] of Object.entries(candidate.ids)) names.set(value, `${label}.${name}`);
  }
  const ordered = [...names].sort(([a], [b]) => b.length - a.length);
  return (value: string) => {
    let out = value;
    for (const [from, to] of ordered) out = out.replaceAll(from, to);
    return out
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>")
      .replace(/\b[0-9a-f]{64}\b/g, "<sha>")
      .replace(/Fixture job [0-9a-f]{4}/g, "Fixture job")
      .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|\+\d\d:\d\d)/g, "<time>");
  };
}

/** `search_text` is sorted by value in the database, and the seeded words are random. */
function stable(column: string, shown: string) {
  if (column !== "search_text" || shown === "null") return shown;
  return JSON.stringify((JSON.parse(shown) as string).split("\n").sort().join("\n"));
}

/** What happened, per table, to the rows that belong to each seeded candidate. */
async function record(
  fx: PipelineFixture,
  seeded: Record<string, SeededCandidate>,
  run: () => Promise<unknown>,
) {
  const normalise = normaliser(fx, seeded);
  const before = await dump();
  storageDelete.mockClear();
  const result = await run();
  const after = await dump();
  const needles = [fx.workspaceId, ...Object.values(seeded).flatMap((c) => [c.word, ...Object.values(c.ids)])];
  const relevant = (row: Row) => {
    const text = JSON.stringify(row);
    return needles.some((needle) => text.includes(needle));
  };
  const owner = (row: Row) => {
    const text = JSON.stringify(row);
    const found = Object.entries(seeded)
      .filter(([, c]) => [c.word, ...Object.values(c.ids)].some((needle) => text.includes(needle)))
      .map(([label]) => label);
    return found.join("+") || "-";
  };
  const tables: Record<string, string[]> = {};
  for (const [table, rows] of before) {
    const now = after.get(table)!;
    const counts = new Map<string, number>();
    const add = (line: string) => counts.set(line, (counts.get(line) ?? 0) + 1);
    for (const [key, row] of rows) {
      if (!relevant(row)) continue;
      const next = now.get(key);
      if (!next) {
        add(`${owner(row)}: deleted`);
        continue;
      }
      const changed = Object.keys(row)
        .filter((column) => JSON.stringify(row[column]) !== JSON.stringify(next[column]))
        .sort()
        .map((column) => `${column}=${stable(column, normalise(JSON.stringify(next[column])))}`);
      add(`${owner(row)}: ${changed.length ? `updated ${changed.join(" ")}` : "kept"}`);
    }
    for (const [key, row] of now) {
      if (rows.has(key) || !relevant(row)) continue;
      const fields = Object.entries(row)
        .filter(([column, value]) => value !== null && !["id", "created_at", "updated_at"].includes(column))
        .map(([column, value]) => `${column}=${normalise(JSON.stringify(value))}`);
      add(`${owner(row)}: inserted ${fields.sort().join(" ")}`);
    }
    if (counts.size) {
      tables[table] = [...counts].map(([line, n]) => (n > 1 ? `${line} x${n}` : line)).sort();
    }
  }
  return {
    result: normalise(JSON.stringify(result ?? null)).replace(/"durationMs":\d+/, '"durationMs":0'),
    storage: storageDelete.mock.calls.map(([key]) => normalise(String(key))).sort(),
    tables: Object.fromEntries(Object.entries(tables).sort(([a], [b]) => a.localeCompare(b))),
  };
}

const word = () => `canary${randomUUID().replaceAll("-", "").slice(0, 12)}`;

describe.skipIf(!runPipelineIntegration)("candidate lifecycle, table by table", { timeout: 60_000 }, () => {
  const fixtures: PipelineFixture[] = [];
  const fixture = async () => {
    const fx = await createPipelineFixture();
    fixtures.push(fx);
    return fx;
  };
  beforeEach(() => storageDelete.mockReset().mockResolvedValue(undefined));
  afterAll(async () => {
    for (const fx of fixtures) await fx.cleanup();
  });

  const expectRecord = async (name: string, value: unknown) =>
    expect(`${JSON.stringify(value, null, 1)}\n`).toMatchFileSnapshot(`./__snapshots__/${name}.json`);

  it("merge", async () => {
    const fx = await fixture();
    const keep = await seedCandidate(fx, word());
    const gone = await seedCandidate(fx, word());
    const other = await seedCandidate(fx, word());
    await seedDismissal(fx.workspaceId, gone.candidateId, other.candidateId);
    await expectRecord(
      "merge",
      await record(fx, { keep, gone, other }, () =>
        mergeCandidates({ workspaceId: fx.workspaceId, actorUserId: fx.userId, survivorId: keep.candidateId, duplicateId: gone.candidateId }).then(() => "merged"),
      ),
    );
  });

  it("anonymize", async () => {
    const fx = await fixture();
    const mine = await seedCandidate(fx, word());
    const other = await seedCandidate(fx, word());
    await expectRecord(
      "anonymize",
      await record(fx, { mine, other }, async () => {
        const found = await findCandidatePayloads([{ candidateId: mine.candidateId, workspaceId: fx.workspaceId }]);
        return anonymizeCandidateForRetention(mine.candidateId, fx.workspaceId, 12, found.get(mine.candidateId));
      }),
    );
  });

  it("erase", async () => {
    const fx = await fixture();
    const mine = await seedCandidate(fx, word(), { trashed: true });
    const other = await seedCandidate(fx, word());
    await seedDismissal(fx.workspaceId, mine.candidateId, other.candidateId);
    await expectRecord(
      "erase",
      await record(fx, { mine, other }, async () => {
        const out = await permanentlyDeleteCandidate(mine.candidateId, "system", fx.workspaceId);
        return out.ok ? { ...out.stats, durationMs: 0 } : out;
      }),
    );
  });

  it("export", async () => {
    const fx = await fixture();
    const mine = await seedCandidate(fx, word());
    await seedCandidate(fx, word());
    const normalise = normaliser(fx, { mine });
    const exported = await buildCandidateDataExport({ candidateId: mine.candidateId, workspaceId: fx.workspaceId });
    await expectRecord("export", JSON.parse(normalise(JSON.stringify(exported))));
  });
});
