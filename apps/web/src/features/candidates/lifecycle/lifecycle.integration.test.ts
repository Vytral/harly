import { randomUUID } from "node:crypto";

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";

import * as t from "@harly/db";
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
const audit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: audit }));
vi.mock("@/features/jobs/member-access", () => ({
  getActiveMemberPolicy: async () => ({
    permissions: ["candidates:edit", "candidates:delete"],
    scope: { jobAccess: "all", departments: [], regions: [] },
  }),
}));

import { createApplication } from "@/features/applications/create-application";

import { buildCandidateDataExport } from "../../privacy/candidate-export";
import { permanentlyDeleteCandidate } from "../data";
import { mergeCandidates } from "../merge";
import {
  anonymizeCandidateForRetention,
  cleanAnonymizedCandidate,
  findDueCandidatesForRetention,
} from "../retention";
import { findCandidatePayloads } from "../retention-copies";
import { declaredTables, undeclared } from "./coverage.test-support";
import { LONG_AGO, seedCandidate } from "./seed.test.fixtures";

const word = () => `canary${randomUUID().replaceAll("-", "").slice(0, 12)}`;

/** Every text and jsonb column of the database that holds `needle`. */
async function columnsHolding(needle: string): Promise<string[]> {
  const columns = (await db.execute(sql`
    select c.table_name as "table", c.column_name as "column"
    from information_schema.columns c
    inner join information_schema.tables tb
      on tb.table_schema = c.table_schema and tb.table_name = c.table_name
    where c.table_schema = 'public' and tb.table_type = 'BASE TABLE'
      and c.data_type in ('text', 'character varying', 'character', 'json', 'jsonb', 'ARRAY')
    order by 1, 2
  `)) as unknown as Array<{ table: string; column: string }>;
  const found: string[] = [];
  for (const { table, column } of columns) {
    const rows = (await db.execute(sql`
      select 1 from ${sql.identifier(table)}
      where ${sql.identifier(column)}::text ilike ${`%${needle}%`} limit 1
    `)) as unknown as unknown[];
    if (rows.length > 0) found.push(`${table}.${column}`);
  }
  return found;
}

async function rowsOf(workspaceId: string) {
  const tables = (await db.execute(sql`
    select table_name as "table" from information_schema.columns
    where table_schema = 'public' and column_name = 'workspace_id' order by 1
  `)) as unknown as Array<{ table: string }>;
  const out: string[] = [];
  for (const { table } of tables) {
    const rows = (await db.execute(sql`
      select to_jsonb(r)::text as row from ${sql.identifier(table)} r where "workspace_id" = ${workspaceId}
    `)) as unknown as Array<{ row: string }>;
    out.push(...rows.map(({ row }) => `${table} ${row}`));
  }
  return out.sort();
}

describe.skipIf(!runPipelineIntegration)("candidate lifecycle (database)", { timeout: 60_000 }, () => {
  const fixtures: PipelineFixture[] = [];
  const fixture = async () => {
    const fx = await createPipelineFixture();
    fixtures.push(fx);
    return fx;
  };
  beforeEach(() => {
    storageDelete.mockReset().mockResolvedValue(undefined);
    audit.mockReset();
  });
  afterAll(async () => {
    for (const fx of fixtures) {
      await db.delete(t.documentLegalHolds).where(eq(t.documentLegalHolds.workspaceId, fx.workspaceId));
      await fx.cleanup();
    }
  });

  const merge = (fx: PipelineFixture, survivorId: string, duplicateId: string) =>
    mergeCandidates({ workspaceId: fx.workspaceId, actorUserId: fx.userId, survivorId, duplicateId });
  const anonymize = (fx: PipelineFixture, candidateId: string) =>
    anonymizeCandidateForRetention(candidateId, fx.workspaceId, 12);
  const erase = (fx: PipelineFixture, candidateId: string) =>
    permanentlyDeleteCandidate(candidateId, "system", fx.workspaceId);
  const candidate = async (id: string) =>
    (await db.select().from(t.candidates).where(eq(t.candidates.id, id)))[0];
  const consents = (candidateId: string) =>
    db.select().from(t.talentConsents).where(eq(t.talentConsents.candidateId, candidateId));
  async function grant(fx: PipelineFixture, candidateId: string, values: Partial<typeof t.talentConsents.$inferInsert> = {}) {
    const [row] = await db
      .insert(t.talentConsents)
      .values({
        workspaceId: fx.workspaceId,
        candidateId,
        purpose: "talent_pool",
        textVersion: "1",
        textHash: "h",
        locale: "en",
        source: "portal",
        grantedAt: LONG_AGO,
        expiresAt: new Date(Date.now() + 86_400_000),
        ...values,
      })
      .returning();
    return row!;
  }

  it("matches the live catalogue: every candidate table is declared and every cascade exists", async () => {
    const columns = (await db.execute(sql`
      select table_name as "table", column_name as "column" from information_schema.columns
      where table_schema = 'public'
    `)) as unknown as Array<{ table: string; column: string }>;
    expect(undeclared(columns)).toEqual([]);

    const keys = (await db.execute(sql`
      select conname as "name", conrelid::regclass::text as "table",
        confdeltype as "onDelete", confupdtype as "onUpdate"
      from pg_constraint where contype = 'f' and connamespace = 'public'::regnamespace
    `)) as unknown as Array<{ name: string; table: string; onDelete: string; onUpdate: string }>;
    const wrong: string[] = [];
    for (const [table, treatments] of declaredTables()) {
      for (const [process, treatment] of Object.entries(treatments)) {
        if (typeof treatment !== "object" || !("cascade" in treatment)) continue;
        const key = keys.find((row) => row.name === treatment.cascade && row.table.replaceAll('"', "") === table);
        const action = process === "merge" ? key?.onUpdate : key?.onDelete;
        if (action !== "c") wrong.push(`${table}.${process}: ${treatment.cascade}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("leaves the candidate's words only in evidence after anonymization and after erasure", async () => {
    const fx = await fixture();
    const evidence = (column: string) =>
      /^(audit_logs|consent_records|dsar_requests|email_suppressions|signature_|candidate_survey_responses)/.test(column);
    const anonymized = await seedCandidate(fx, word());
    expect(await anonymize(fx, anonymized.candidateId)).toBe("anonymized");
    expect((await columnsHolding(anonymized.word)).filter((column) => !evidence(column))).toEqual([
      // Words the retention rules keep (retention-free-text.integration.test.ts).
      "offers.equity",
      "offers.title",
      // Records of runs, imports and sources that only carry the word as a setting.
      "import_runs.source",
      "workflow_definitions.name",
    ].sort());

    const erased = await seedCandidate(fx, word(), { trashed: true });
    expect((await erase(fx, erased.candidateId)).ok).toBe(true);
    expect((await columnsHolding(erased.word)).filter((column) => !evidence(column))).toEqual([
      "import_runs.source",
      "workflow_definitions.name",
    ].sort());
  });

  it("changes nothing on a second run of each process", async () => {
    const fx = await fixture();
    const keep = await seedCandidate(fx, word());
    const gone = await seedCandidate(fx, word());
    const mine = await seedCandidate(fx, word());
    const erased = await seedCandidate(fx, word(), { trashed: true });
    await merge(fx, keep.candidateId, gone.candidateId);
    await anonymize(fx, mine.candidateId);
    await erase(fx, erased.candidateId);
    // The second pass retention makes some minutes later.
    await cleanAnonymizedCandidate(mine.candidateId, fx.workspaceId);
    const settled = await rowsOf(fx.workspaceId);

    await expect(merge(fx, keep.candidateId, gone.candidateId)).rejects.toThrow("These records were already merged.");
    expect(await anonymize(fx, mine.candidateId)).toBe("failed");
    expect(await anonymize(fx, gone.candidateId)).toBe("skipped_merged");
    expect(await cleanAnonymizedCandidate(mine.candidateId, fx.workspaceId)).toBe("cleaned");
    expect((await erase(fx, erased.candidateId)).ok).toBe(false);
    expect(await rowsOf(fx.workspaceId)).toEqual(settled);
  });

  it("acts only in its workspace when two share an address", async () => {
    const fx = await fixture();
    const elsewhere = await fixture();
    const shared = word();
    const a = await seedCandidate(fx, shared, { trashed: true });
    const b = await seedCandidate(elsewhere, shared);
    const before = await rowsOf(elsewhere.workspaceId);
    expect((await erase(fx, a.candidateId)).ok).toBe(true);
    expect(await rowsOf(elsewhere.workspaceId)).toEqual(before);

    const c = await seedCandidate(fx, word());
    await db.update(t.candidates).set({ email: b.email }).where(eq(t.candidates.id, c.candidateId));
    expect(await anonymize(fx, c.candidateId)).toBe("anonymized");
    expect(await rowsOf(elsewhere.workspaceId)).toEqual(before);
    expect(
      await buildCandidateDataExport({ candidateId: b.candidateId, workspaceId: fx.workspaceId }),
    ).toBeNull();
  });

  it("clears a run and an email that only their subject columns tie to the candidate", async () => {
    const fx = await fixture();
    const mine = await seedCandidate(fx, word());
    const found = await findCandidatePayloads([{ candidateId: mine.candidateId, workspaceId: fx.workspaceId }]);
    const [run] = await db
      .insert(t.workflowRuns)
      .values({ workspaceId: fx.workspaceId, workflowId: mine.ids.workflow!, triggerEvent: "application.rejected", candidateId: mine.candidateId, triggerPayload: { late: mine.word }, status: "succeeded" })
      .returning();
    await db.insert(t.emailOutbox).values({ workspaceId: fx.workspaceId, kind: "pipeline.rejected", payload: { subject: mine.word }, candidateId: mine.candidateId });
    expect(await anonymizeCandidateForRetention(mine.candidateId, fx.workspaceId, 12, found.get(mine.candidateId))).toBe("anonymized");
    const [after] = await db.select().from(t.workflowRuns).where(eq(t.workflowRuns.id, run!.id));
    expect(after!.triggerPayload).toEqual({});
    expect(await db.select().from(t.emailOutbox).where(eq(t.emailOutbox.workspaceId, fx.workspaceId))).toEqual([]);
  });

  it("lets a live talent consent move only the automatic date", async () => {
    const fx = await fixture();
    const make = async () => {
      const { candidateId } = await fx.addApplication({ stageId: fx.stages.rejected!.id, status: "rejected" });
      await db.update(t.candidates).set({ updatedAt: LONG_AGO }).where(eq(t.candidates.id, candidateId));
      await db.update(t.applications).set({ updatedAt: LONG_AGO }).where(eq(t.applications.candidateId, candidateId));
      return candidateId;
    };
    await db
      .insert(t.workspaceSettings)
      .values({ organizationId: fx.workspaceId, dataRetentionEnabled: true, dataRetentionApplicantsMonths: 6 });
    const consented = await make();
    const expired = await make();
    const erasable = await make();
    await grant(fx, consented);
    await grant(fx, expired, { expiresAt: new Date(Date.now() - 1000) });
    await grant(fx, erasable);

    const due = (await findDueCandidatesForRetention(1000)).map((row) => row.id);
    expect(due).toContain(expired);
    expect(due).not.toContain(consented);
    expect(await anonymize(fx, consented)).toBe("skipped_talent_consent");

    // An erasure request wins over the consent.
    await db.update(t.candidates).set({ deletedAt: new Date() }).where(eq(t.candidates.id, erasable));
    expect((await erase(fx, erasable)).ok).toBe(true);
    expect(await consents(erasable)).toEqual([]);
  });

  it("keeps a candidate on legal hold whatever their consent", async () => {
    const fx = await fixture();
    const mine = await seedCandidate(fx, word());
    await grant(fx, mine.candidateId, { textVersion: "2", supersededAt: null, withdrawnAt: new Date() });
    await db.insert(t.documentLegalHolds).values({ workspaceId: fx.workspaceId, documentId: mine.ids.document!, reason: "dispute" });
    expect(await anonymize(fx, mine.candidateId)).toBe("skipped_legal_hold");
    await db.update(t.candidates).set({ deletedAt: new Date() }).where(eq(t.candidates.id, mine.candidateId));
    expect(await erase(fx, mine.candidateId)).toMatchObject({ ok: false, legalHold: true });
    expect(await consents(mine.candidateId)).toHaveLength(2);
    expect(storageDelete).not.toHaveBeenCalled();
  });

  it.each([
    { name: "the survivor's live grant stays", kept: {}, moved: {}, live: "kept" },
    { name: "a lone grant moves", kept: null, moved: {}, live: "moved" },
    { name: "a later withdrawal on the duplicate ends the survivor's", kept: {}, moved: { withdrawnAt: new Date() }, live: null },
    { name: "a later withdrawal on the survivor ends the duplicate's", kept: { withdrawnAt: new Date() }, moved: {}, live: null },
    { name: "a newer grant survives an older withdrawal", kept: { grantedAt: new Date() }, moved: { withdrawnAt: new Date(LONG_AGO.getTime() + 1000) }, live: "kept" },
  ])("merges talent consents: $name", async ({ kept, moved, live }) => {
    const fx = await fixture();
    const survivor = (await fx.addApplication({ stageId: fx.stages.rejected!.id, status: "rejected" })).candidateId;
    const duplicate = (await fx.addApplication({ stageId: fx.stages.rejected!.id, status: "rejected" })).candidateId;
    const grants = {
      kept: kept ? await grant(fx, survivor, kept) : null,
      moved: await grant(fx, duplicate, moved),
    };
    await merge(fx, survivor, duplicate);
    const rows = await consents(survivor);
    expect(rows).toHaveLength(grants.kept ? 2 : 1);
    expect(rows.filter((row) => !row.withdrawnAt && !row.supersededAt).map((row) => row.id)).toEqual(
      live ? [grants[live as "kept" | "moved"]!.id] : [],
    );
    // Who granted what outlives both records.
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "candidate.merged",
        metadata: expect.objectContaining({ talentConsentsFromDuplicate: [grants.moved.id] }),
      }),
    );
  });

  async function apply(fx: PipelineFixture, email: string) {
    const jobId = (await fx.addJob()).jobId;
    return createApplication({
      workspaceId: fx.workspaceId,
      jobId,
      channel: "manual",
      actorUserId: fx.userId,
      candidate: {
        kind: "profile",
        values: { firstName: "Late", lastName: "Applicant", email, educationEntries: [], experienceEntries: [] } as never,
      },
    });
  }

  it("never puts a new application on a merged or anonymized record when they race", async () => {
    for (let round = 0; round < 4; round += 1) {
      const fx = await fixture();
      const keep = await seedCandidate(fx, word());
      const gone = await seedCandidate(fx, word());
      const [merged, outcome, applied] = await Promise.allSettled([
        merge(fx, keep.candidateId, gone.candidateId),
        anonymize(fx, gone.candidateId),
        apply(fx, gone.email),
      ]);
      if (applied.status === "rejected") throw applied.reason;
      const record = (await candidate(gone.candidateId))!;
      // One of the two processes won; neither ran on the other's result.
      expect(Boolean(record.mergedIntoId)).toBe(merged.status === "fulfilled");
      expect(Boolean(record.anonymizedAt)).toBe(outcome.status === "fulfilled" && outcome.value === "anonymized");
      expect(record.mergedIntoId && record.anonymizedAt).toBeFalsy();
      if (record.mergedIntoId || record.anonymizedAt) {
        const active = await db
          .select({ id: t.applications.id })
          .from(t.applications)
          .where(and(inArray(t.applications.candidateId, [gone.candidateId]), eq(t.applications.status, "active")));
        expect(active).toEqual([]);
      }
    }
  });
  it("makes an application wait for a process holding the record, then looks again", async () => {
    const fx = await fixture();
    const mine = await seedCandidate(fx, word());
    // An erasure record would refuse the application for another reason.
    await db.delete(t.candidateDeletionJobs).where(eq(t.candidateDeletionJobs.candidateId, mine.candidateId));
    let applying: ReturnType<typeof apply> | undefined;
    // What merge and anonymization do: lock the record, then give up its address.
    await db.transaction(async (tx) => {
      await tx.select({ id: t.candidates.id }).from(t.candidates).where(eq(t.candidates.id, mine.candidateId)).for("update");
      await tx.update(t.candidates).set({ email: `gone+${mine.candidateId}@merged.invalid` }).where(eq(t.candidates.id, mine.candidateId));
      applying = apply(fx, mine.email);
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    const outcome = await applying!;
    expect(outcome.ok && outcome.candidate.id).not.toBe(mine.candidateId);
    expect(outcome.ok).toBe(true);
  });


  it("takes the person out of the names of saved views, shared or private, and of nothing else", async () => {
    const fx = await fixture();
    for (const [remove, expected] of [
      [anonymize, "anonymized"],
      [erase, "erased"],
    ] as const) {
      const tag = word();
      const email = `${tag}@example.test`;
      const make = async () => {
        const [person] = await db
          .insert(t.candidates)
          .values({
            workspaceId: fx.workspaceId,
            firstName: "Will",
            lastName: `Hópe${tag}`,
            email,
            updatedAt: LONG_AGO,
            deletedAt: expected === "erased" ? LONG_AGO : null,
          })
          .returning({ id: t.candidates.id });
        await db.insert(t.applications).values({
          workspaceId: fx.workspaceId,
          candidateId: person!.id,
          jobId: fx.jobId,
          currentStageId: fx.stages.rejected!.id,
          status: "rejected",
          appliedAt: LONG_AGO,
          updatedAt: LONG_AGO,
        });
        return person!.id;
      };
      const candidateId = await make();
      const view = async (name: string, visibility: "private" | "workspace") => {
        const [row] = await db
          .insert(t.savedViews)
          .values({ workspaceId: fx.workspaceId, userId: fx.userId, surface: "tasks", name, query: "", visibility })
          .returning({ id: t.savedViews.id });
        return row!.id;
      };
      const named = [
        await view(`Call will hope${tag} today`, "private"),
        await view(`HOPE${tag}, Will`, "workspace"),
        await view(`Mail ${email}`, "private"),
      ];
      const others = [
        await view(`Will ${tag} join?`, "private"),
        await view(`Hope${tag} is all we will need`, "workspace"),
        await view(`Mail x${email}`, "private"),
      ];
      await remove(fx, candidateId);
      const names = async (ids: string[]) => {
        const rows = await db.select().from(t.savedViews).where(inArray(t.savedViews.id, ids));
        return ids.map((id) => rows.find((row) => row.id === id)!.name);
      };
      expect(await names(named), expected).toEqual(["Call Redacted today", "Redacted", "Mail Redacted"]);
      expect(await names(others), expected).toEqual([`Will ${tag} join?`, `Hope${tag} is all we will need`, `Mail x${email}`]);
      await db.delete(t.savedViews).where(inArray(t.savedViews.id, [...named, ...others]));
    }
  });
});

