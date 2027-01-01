import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";

import {
  applications,
  candidateMessages,
  candidates,
  candidateTags,
  db,
  jobStages,
  jobs,
  jobHiringTeam,
  tasks,
} from "@harly/db";

import { getDirectoryNeighbours } from "@/features/candidates/queue-neighbors";
import { createApplication } from "@/features/applications/create-application";
import { BUILTIN_ROLE_PERMISSIONS } from "@/features/workspaces/permissions";
import type { WorkspaceSearchActor } from "@/features/search/scope";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";
import { backfillCandidateActivity } from "./backfill";
import type { CandidateFilter } from "./candidate-filter";
import { listCandidateIds, listCandidatePage } from "./candidate-page";
import { listCandidateFacet } from "./facets";

vi.mock("@/features/applications/notifications", () => ({
  sendApplicationReceivedEmails: vi.fn(),
}));

describe.skipIf(!runPipelineIntegration)("candidate filter engine (database)", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  let owner: WorkspaceSearchActor;
  let scoped: WorkspaceSearchActor;
  let hiddenJob: Awaited<ReturnType<PipelineFixture["addJob"]>>;

  const add = async (values: Partial<typeof candidates.$inferInsert> = {}, stage?: string, jobId?: string) => {
    const made = await fx.addApplication({ stageId: stage ?? fx.stages.screening!.id, jobId });
    if (Object.keys(values).length) {
      await db.update(candidates).set(values).where(eq(candidates.id, made.candidateId));
    }
    return made;
  };
  const reset = () => db.delete(candidates).where(eq(candidates.workspaceId, fx.workspaceId));
  const ids = async (filter: CandidateFilter, actor = owner) =>
    (await listCandidateIds(actor, filter, { max: 1000 })).map((row) => row.candidateId);
  /** Every page, following the cursors. */
  async function walk(filter: CandidateFilter, limit: number, between?: () => Promise<unknown>) {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await listCandidatePage(owner, filter, { limit, cursor });
      seen.push(...page.ids);
      cursor = page.nextCursor;
      if (between) await between();
    } while (cursor);
    return seen;
  }
  const nullActivity = (candidateIds?: string[]) =>
    db.execute(
      sql`update candidates set last_activity_at = null where workspace_id = ${fx.workspaceId} ${
        candidateIds ? sql`and id in (${sql.join(candidateIds.map((id) => sql`${id}::uuid`), sql`, `)})` : sql``
      }`,
    );
  const column = async (id: string) =>
    (await db.select().from(candidates).where(eq(candidates.id, id)))[0]!;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    await other.addApplication({ stageId: other.stages.screening!.id });
    hiddenJob = await fx.addJob();
    await db.insert(jobHiringTeam).values({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId: fx.userId, role: "recruiter" });
    owner = {
      workspaceId: fx.workspaceId,
      userId: fx.userId,
      permissions: BUILTIN_ROLE_PERMISSIONS.owner,
      scope: { jobAccess: "all", departments: [], regions: [] },
    };
    scoped = { ...owner, scope: { jobAccess: "assigned", departments: [], regions: [] } };
  });

  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
  });

  it("returns nothing without candidates:view and never another workspace", async () => {
    await reset();
    const mine = await add();
    expect(await ids({})).toEqual([mine.candidateId]);
    const blind = { ...owner, permissions: [] };
    expect(await ids({}, blind)).toEqual([]);
    expect((await listCandidatePage(blind, {}, { limit: 10 })).total.value).toBe(0);
    expect(await listCandidateFacet(blind, "tag")).toEqual([]);
  });

  it("applies the job scope before any filter, to rows, totals and options", async () => {
    await reset();
    const visible = await add();
    const hidden = await add({ firstName: "Hidden", skills: ["cobol"] }, hiddenJob.stages.screening!.id, hiddenJob.jobId);
    await db.insert(candidateTags).values({ workspaceId: fx.workspaceId, candidateId: hidden.candidateId, label: "secret-tag" });
    await db.update(applications).set({ source: "secret-source" }).where(eq(applications.id, hidden.applicationId));

    for (const filter of [{}, { q: "Hidden" }, { tag: ["secret-tag"] }, { skill: ["cobol"] }, { source: ["secret-source"] }]) {
      expect(await ids(filter, scoped), JSON.stringify(filter)).not.toContain(hidden.candidateId);
      expect(await ids(filter), JSON.stringify(filter)).toContain(hidden.candidateId);
    }
    expect((await listCandidatePage(scoped, {}, { limit: 10 })).total.value).toBe(1);
    expect(await ids({}, scoped)).toEqual([visible.candidateId]);
    for (const key of ["tag", "source", "skill"] as const) {
      expect((await listCandidateFacet(scoped, key)).length, key).toBe(0);
      expect((await listCandidateFacet(owner, key)).length, key).toBeGreaterThan(0);
    }
  });

  it("keyset pages neither skip nor repeat over ties, in every sort", async () => {
    await reset();
    const made = [];
    for (let n = 0; n < 9; n += 1) made.push(await add({ firstName: "Same", lastName: n < 5 ? "Name" : "Other" }));
    const tie = new Date("2026-02-01T00:00:00Z");
    await db.update(candidates).set({ lastActivityAt: tie, updatedAt: tie }).where(eq(candidates.workspaceId, fx.workspaceId));
    await db.update(applications).set({ appliedAt: tie }).where(eq(applications.workspaceId, fx.workspaceId));
    for (const sort of ["recent", "modified", "name", "oldest"] as const) {
      const walked = await walk({ sort }, 2);
      expect(walked, sort).toEqual(await ids({ sort }));
      expect(new Set(walked).size, sort).toBe(made.length);
    }
  });

  it("keeps microseconds in the cursor", async () => {
    await reset();
    for (let n = 0; n < 4; n += 1) {
      const { candidateId } = await add();
      await db.execute(sql`update candidates set last_activity_at = '2026-01-01T00:00:00.000Z'::timestamptz + make_interval(secs => ${n} / 1000000.0) where id = ${candidateId}::uuid`);
    }
    expect(await walk({}, 1)).toEqual(await ids({}));
  });

  it("pages people without an application under the oldest sort", async () => {
    await reset();
    await add();
    await db.insert(candidates).values(
      [1, 2, 3].map((n) => ({ workspaceId: fx.workspaceId, firstName: "No", lastName: `App${n}`, email: `noapp${n}@example.test` })),
    );
    const walked = await walk({ sort: "oldest" }, 1);
    expect(walked).toHaveLength(4);
    expect(new Set(walked).size).toBe(4);
  });

  it("returns people touched while paging, so an update loses nobody", async () => {
    await reset();
    const made = [];
    for (let n = 0; n < 6; n += 1) {
      const { candidateId } = await add();
      await db.update(candidates).set({ lastActivityAt: new Date(Date.UTC(2026, 0, 1 + n)) }).where(eq(candidates.id, candidateId));
      made.push(candidateId);
    }
    const first = await listCandidatePage(owner, {}, { limit: 2 });
    // Not shown yet, and now at the top of the list.
    await db.update(candidates).set({ headline: "edited" }).where(eq(candidates.id, made[0]!));
    const shown = [...first.ids];
    let cursor = first.nextCursor;
    const moved: string[] = [];
    while (cursor) {
      const page = await listCandidatePage(owner, {}, { limit: 2, cursor });
      shown.push(...page.ids);
      moved.push(...page.movedIds);
      cursor = page.nextCursor;
    }
    expect(moved).toContain(made[0]);
    expect(new Set(shown).size).toBe(shown.length);
    expect(new Set([...shown, ...moved]).size).toBe(made.length);
  });

  it("refuses a cursor from another sort", async () => {
    await reset();
    await add();
    await add();
    const page = await listCandidatePage(owner, {}, { limit: 1 });
    await expect(listCandidatePage(owner, { sort: "name" }, { limit: 1, cursor: page.nextCursor })).rejects.toThrow("Invalid list cursor");
  });

  it("walks the profile pager in the list's order", async () => {
    await reset();
    for (let n = 0; n < 4; n += 1) {
      const { candidateId } = await add({}, n % 2 ? fx.stages.interview!.id : fx.stages.screening!.id);
      await db.update(candidates).set({ lastName: `L${3 - n}` }).where(eq(candidates.id, candidateId));
    }
    for (const sort of ["recent", "name", "oldest"] as const) {
      const filter = { stage: ["Screening", "Interview"], sort };
      const list = await listCandidateIds(owner, filter, { max: 10 });
      for (const [index, row] of list.entries()) {
        const at = await getDirectoryNeighbours(owner, { stage: filter.stage, sort }, row.candidateId);
        expect(at.position, sort).toBe(index + 1);
        expect(at.total).toBe(list.length);
        expect(at.prev?.candidateId ?? null).toBe(list[index - 1]?.candidateId ?? null);
        expect(at.next?.candidateId ?? null).toBe(list[index + 1]?.candidateId ?? null);
        expect(at.next?.applicationId ?? null).toBe(list[index + 1]?.applicationId ?? null);
      }
    }
  });

  describe("activity backfill", () => {
    async function legacy() {
      await reset();
      const made: string[] = [];
      for (let n = 0; n < 7; n += 1) {
        const { candidateId, applicationId } = await add();
        await db.update(candidates).set({ updatedAt: new Date(Date.UTC(2026, 0, 1 + n)) }).where(eq(candidates.id, candidateId));
        // The first one applied again long after their last edit.
        await db.update(applications).set({ appliedAt: new Date(Date.UTC(2025, 0, 1 + n)) }).where(eq(applications.id, applicationId));
        if (n === 0) await db.update(applications).set({ appliedAt: new Date(Date.UTC(2026, 5, 1)) }).where(eq(applications.id, applicationId));
        made.push(candidateId);
      }
      await nullActivity();
      return made;
    }

    it("orders correctly with none, some and all rows filled, and pages the same across runs", async () => {
      const made = await legacy();
      const expected = [made[0]!, ...made.slice(1).reverse()];
      expect(await ids({})).toEqual(expected);
      expect(await walk({}, 2)).toEqual(expected);
      // A batch runs between every page.
      expect(await walk({}, 2, () => backfillCandidateActivity({ batch: 2, maxBatches: 1 }))).toEqual(expected);
      expect(await ids({})).toEqual(expected);
    });

    it("fills in bounded batches, is idempotent and leaves updated_at alone", async () => {
      const made = await legacy();
      await backfillCandidateActivity();
      await nullActivity(made);
      const before = await column(made[0]!);
      expect(await backfillCandidateActivity({ batch: 3, maxBatches: 1 })).toBe(3);
      expect(await backfillCandidateActivity({ batch: 3 })).toBeGreaterThanOrEqual(4);
      expect(await backfillCandidateActivity()).toBe(0);
      const after = await column(made[0]!);
      expect(after.lastActivityAt).toEqual(new Date(Date.UTC(2026, 5, 1)));
      expect(after.updatedAt).toEqual(before.updatedAt);
    });

    it("does nothing in a workspace with no rows", async () => {
      await reset();
      expect(await ids({})).toEqual([]);
      expect((await listCandidatePage(owner, {}, { limit: 10 })).nextCursor).toBeNull();
    });
  });

  describe("activity writes", () => {
    it("stamps inserts and updates", async () => {
      await reset();
      const { candidateId } = await add();
      expect((await column(candidateId)).lastActivityAt).not.toBeNull();
      await db.execute(sql`update candidates set last_activity_at = '2020-01-01' where id = ${candidateId}::uuid`);
      await db.update(candidates).set({ headline: "new" }).where(eq(candidates.id, candidateId));
      expect((await column(candidateId)).lastActivityAt!.getUTCFullYear()).toBeGreaterThan(2020);
    });

    it("moves a person up when an application is created, without editing the profile", async () => {
      await reset();
      const { candidateId } = await add();
      const old = new Date("2020-01-01T00:00:00Z");
      await db.update(candidates).set({ lastActivityAt: old, updatedAt: old, preferredEmailLocale: "en" }).where(eq(candidates.id, candidateId));
      const { jobId } = await fx.addJob();
      await db.update(jobs).set({ applicationConfig: { resumeRequired: false, questions: [] } }).where(eq(jobs.id, jobId));
      const email = (await column(candidateId)).email;
      const result = await createApplication({
        workspaceId: fx.workspaceId,
        jobId,
        channel: "api",
        candidate: { kind: "profile", values: { firstName: "A", lastName: "B", email, educationEntries: [], experienceEntries: [], questionAnswers: {} } as never },
        actorUserId: fx.userId,
      });
      expect(result.ok).toBe(true);
      const after = await column(candidateId);
      expect(after.lastActivityAt!.getTime()).toBeGreaterThan(old.getTime());
      expect(after.updatedAt).toEqual(old);
    });
  });

  describe("filters", () => {
    it("matches stage meaning by kind, a NULL kind included", async () => {
      await reset();
      const interview = await add({}, fx.stages.interview!.id);
      const legacy = await add({}, fx.stages.offer!.id);
      const [stage] = await db.select().from(jobStages).where(eq(jobStages.id, fx.stages.offer!.id));
      await db.update(jobStages).set({ kind: null }).where(eq(jobStages.id, stage!.id));
      await db.update(jobStages).set({ name: "Chat with the team" }).where(eq(jobStages.id, fx.stages.interview!.id));
      expect(await ids({ stageKind: ["interview"] })).toEqual([interview.candidateId]);
      expect(await ids({ stageKind: ["offer"] })).toEqual([legacy.candidateId]);
      await db.update(jobStages).set({ kind: "offer" }).where(eq(jobStages.id, stage!.id));
      await db.update(jobStages).set({ name: "Interview" }).where(eq(jobStages.id, fx.stages.interview!.id));
    });

    it("ORs values of a field, ANDs fields on one application, and matches tags any or all", async () => {
      await reset();
      const a = await add();
      const b = await add({}, fx.stages.interview!.id);
      await db.update(applications).set({ source: "referral" }).where(eq(applications.id, a.applicationId));
      await db.insert(candidateTags).values([
        { workspaceId: fx.workspaceId, candidateId: a.candidateId, label: "x" },
        { workspaceId: fx.workspaceId, candidateId: a.candidateId, label: "y" },
        { workspaceId: fx.workspaceId, candidateId: b.candidateId, label: "x" },
      ]);
      const both = [a.candidateId, b.candidateId].sort();
      expect((await ids({ stage: ["Screening", "Interview"] })).sort()).toEqual(both);
      expect(await ids({ stage: ["Screening", "Interview"], source: ["referral"] })).toEqual([a.candidateId]);
      expect((await ids({ tag: ["x", "y"] })).sort()).toEqual(both);
      expect(await ids({ tag: ["x", "y"], tagMode: "all" })).toEqual([a.candidateId]);
      expect((await ids({ owner: ["none"] })).sort()).toEqual(both);
      expect(await ids({ owner: ["me"] })).toEqual([]);
    });

    it("never matches anonymized people on who they are", async () => {
      await reset();
      const gone = await add({ anonymizedAt: new Date(), headline: "Zebra keeper" });
      await db.update(applications).set({ status: "rejected", rejectionReasonCode: "other" }).where(eq(applications.id, gone.applicationId));
      expect(await ids({})).toEqual([gone.candidateId]);
      expect(await ids({ status: ["rejected"] })).toEqual([gone.candidateId]);
      expect(await ids({ q: "zebra" })).toEqual([]);
      expect(await ids({ reason: ["other"] })).toEqual([]);
    });

    it("hides follow-ups from who may not read tasks", async () => {
      await reset();
      const due = await add();
      const idle = await add();
      await db.insert(tasks).values({
        workspaceId: fx.workspaceId,
        title: "Call",
        ownerId: fx.userId,
        createdById: fx.userId,
        applicationId: due.applicationId,
        candidateId: due.candidateId,
        kind: "follow_up",
        dueDate: new Date("2020-01-01T00:00:00Z"),
      });
      expect(await ids({ followUp: "due" })).toEqual([due.candidateId]);
      expect(await ids({ followUp: "none" })).toEqual([idle.candidateId]);
      const noTasks = { ...owner, permissions: ["candidates:view" as const] };
      expect(await ids({ followUp: "due" }, noTasks)).toEqual([]);
      expect(await ids({ followUp: "none" }, noTasks)).toEqual([]);
    });

    it("answers 'not contacted since' from what the viewer can see", async () => {
      await reset();
      const person = await add();
      const [elsewhere] = await db
        .insert(applications)
        .values({ workspaceId: fx.workspaceId, candidateId: person.candidateId, jobId: hiddenJob.jobId, currentStageId: hiddenJob.stages.screening!.id })
        .returning({ id: applications.id });
      await db.insert(candidateMessages).values({
        workspaceId: fx.workspaceId,
        candidateId: person.candidateId,
        applicationId: elsewhere!.id,
        toEmail: "a@example.test",
        subject: "Hi",
        body: "Hi",
      });
      expect(await ids({ contactedBefore: "2020-01-01" })).toEqual([]);
      expect(await ids({ contactedBefore: "2020-01-01" }, scoped)).toEqual([person.candidateId]);
    });

    it("accepts a field registry", async () => {
      await reset();
      const hit = await add({ timezone: "Europe/Madrid" });
      await add();
      const registry = [
        { key: "custom.zone", on: "candidate" as const, where: (values: readonly string[]) => sql`${candidates.timezone} = ${values[0]!}` },
      ];
      const found = await listCandidateIds(owner, { custom: { "custom.zone": ["Europe/Madrid"] } }, { max: 10, registry });
      expect(found.map((row) => row.candidateId)).toEqual([hit.candidateId]);
    });

    it("counts up to the cap and says so", async () => {
      await reset();
      await db.insert(candidates).values(
        Array.from({ length: 1002 }, (_, n) => ({ workspaceId: fx.workspaceId, firstName: "Many", lastName: `${n}`, email: `many${n}@example.test` })),
      );
      expect((await listCandidatePage(owner, {}, { limit: 10 })).total).toEqual({ value: 1000, capped: true });
      expect((await listCandidatePage(owner, {}, { limit: 10, count: "exact" })).total).toEqual({ value: 1002, capped: false });
    });
  });
});
