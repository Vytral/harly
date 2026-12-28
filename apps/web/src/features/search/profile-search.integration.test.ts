import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import {
  applications,
  candidateFiles,
  candidateNotes,
  candidateTags,
  candidates,
  cronRuns,
  db,
  jobs,
} from "@harly/db";

import { updateCandidateForApi } from "@/features/candidates/service";
import { candidateFilterSql } from "@/features/filters/candidate-sql";
import type { Permission, RoleScope } from "@/features/workspaces/permissions";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

import type { WorkspaceSearchHit } from "./results";
import type { WorkspaceSearchActor } from "./scope";
import { backfillCandidateActivity } from "@/features/filters/backfill";
import { refreshCandidateSearchText, rewriteSearchText } from "./search-text";
import { searchWorkspaceForActor } from "./workspace-search";

const JOB = `search-text-test-${randomUUID().slice(0, 8)}`;
const OPEN: RoleScope = { jobAccess: "all", departments: [], regions: [] };
const SCOPED: RoleScope = { jobAccess: "all", departments: ["Engineering"], regions: [] };
const PERMISSIONS: Permission[] = ["candidates:view"];

describe.skipIf(!runPipelineIntegration)("search beyond contact details (database)", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  const ids: Record<string, string> = {};

  const actor = (overrides: Partial<WorkspaceSearchActor> = {}): WorkspaceSearchActor => ({
    workspaceId: fx.workspaceId,
    userId: fx.userId,
    permissions: PERMISSIONS,
    scope: OPEN,
    ...overrides,
  });

  async function hits(query: string, who = actor()): Promise<WorkspaceSearchHit[]> {
    const results = await searchWorkspaceForActor(who, query, { profile: true });
    return results.groups.candidates?.hits ?? [];
  }
  const found = async (query: string, who?: WorkspaceSearchActor) =>
    (await hits(query, who)).map((hit) => hit.id);
  const listed = async (q: string, who = actor()) =>
    (await db.select({ id: candidates.id }).from(candidates).where(and(...candidateFilterSql(who, { q })))).map(
      (row) => row.id,
    );

  async function person(
    key: string,
    workspace: PipelineFixture,
    values: Partial<typeof candidates.$inferInsert> = {},
    jobId: string | null = workspace.jobId,
    stageId = workspace.stages.applied!.id,
  ) {
    const [row] = await db
      .insert(candidates)
      .values({
        workspaceId: workspace.workspaceId,
        firstName: key,
        lastName: "Sample",
        email: `${key.toLowerCase()}-${randomUUID().slice(0, 8)}@example.test`,
        ...values,
      })
      .returning({ id: candidates.id });
    ids[key] = row.id;
    if (jobId) {
      await db.insert(applications).values({
        workspaceId: workspace.workspaceId,
        candidateId: row.id,
        jobId,
        currentStageId: stageId,
      });
    }
    return row.id;
  }

  const note = (candidateId: string, body: string, workspace = fx) =>
    db.insert(candidateNotes).values({ workspaceId: workspace.workspaceId, candidateId, authorId: workspace.userId, body });

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    await db.update(jobs).set({ title: "Data Analyst", department: "Engineering" }).where(eq(jobs.id, fx.jobId));
    const sales = await fx.addJob();
    await db.update(jobs).set({ title: "Sales Lead", department: "Sales" }).where(eq(jobs.id, sales.jobId));

    await person("Tagged", fx);
    await db.insert(candidateTags).values({ workspaceId: fx.workspaceId, candidateId: ids.Tagged!, label: "Zephyrine referral" });
    await person("Noted", fx);
    await note(ids.Noted!, "Spoke about the zephyrine migration.");
    await person("Skilled", fx, { skills: ["Zephyrine"] });
    await person("Employed", fx, {
      experienceEntries: [
        { id: "1", company: "Quorvex Labs", title: "Tidal Engineer", startDate: null, endDate: null, current: null, location: null, description: null },
      ],
    });
    await person("Parsed", fx);
    await db.insert(candidateFiles).values({
      workspaceId: fx.workspaceId,
      candidateId: ids.Parsed!,
      fileName: "resume.pdf",
      fileUrl: "synthetic/resume.pdf",
      parsedSkills: ["Marrowglass"],
    });
    await person("Zephyrine", fx, { createdAt: new Date("2020-01-01") });
    await person("Outside", fx, {}, sales.jobId, sales.stages.applied!.id);
    await note(ids.Outside!, "zephyrine outside the department");
    await person("Anonymized", fx, { anonymizedAt: new Date(), skills: ["Zephyrine"], searchText: "zephyrine" });
    await note(ids.Anonymized!, "zephyrine");
    await db.insert(candidateTags).values({ workspaceId: fx.workspaceId, candidateId: ids.Anonymized!, label: "zephyrine" });
    await person("Trashed", fx, { deletedAt: new Date() });
    await note(ids.Trashed!, "zephyrine");
    await person("Foreign", other, { skills: ["Zephyrine"] });
    await note(ids.Foreign!, "zephyrine", other);
    await refreshCandidateSearchText(JOB);
  });

  afterAll(async () => {
    await db.delete(cronRuns).where(eq(cronRuns.job, JOB));
    await other?.cleanup();
    await fx?.cleanup();
  });

  it("finds people by tag, note, skill and employer and says which, without quoting it", async () => {
    const rows = await hits("zephyrine");
    const matched = Object.fromEntries(rows.map((hit) => [hit.id, hit.matched]));
    expect(matched[ids.Tagged!]).toEqual(["tag"]);
    expect(matched[ids.Noted!]).toEqual(["note"]);
    expect(matched[ids.Skilled!]).toEqual(["profile"]);
    expect(JSON.stringify(rows)).not.toContain("migration");
    expect(await found("quorvex")).toEqual([ids.Employed]);
    expect(await found("tidal engineer")).toEqual([ids.Employed]);
    expect(await found("marrowglass")).toEqual([ids.Parsed]);
  });

  it("puts a name match first however old it is, and reads no further once the group is full", async () => {
    expect((await found("zephyrine"))[0]).toBe(ids.Zephyrine);
    const one = await searchWorkspaceForActor(actor(), "zephyrine", { profile: true, limitPerGroup: 1 });
    expect(one.groups.candidates).toMatchObject({ hasMore: true });
    expect(one.groups.candidates!.hits.map((hit) => hit.id)).toEqual([ids.Zephyrine]);
  });

  it("never finds anonymized, trashed or another workspace's people", async () => {
    const rows = await found("zephyrine");
    for (const key of ["Anonymized", "Trashed", "Foreign"]) expect(rows).not.toContain(ids[key]);
    const list = await listed("zephyrine");
    for (const key of ["Anonymized", "Trashed", "Foreign"]) expect(list).not.toContain(ids[key]);
  });

  it("keeps a scoped role inside its jobs, in rows, counts and the list", async () => {
    const scoped = actor({ scope: SCOPED });
    expect(await found("zephyrine")).toContain(ids.Outside);
    expect(await found("zephyrine", scoped)).not.toContain(ids.Outside);
    expect(await found("outside the department", scoped)).toEqual([]);
    const nothing = await searchWorkspaceForActor(scoped, "outside the department", { profile: true });
    expect(nothing.groups.candidates).toMatchObject({ hits: [], hasMore: false });
    expect(await listed("zephyrine", scoped)).not.toContain(ids.Outside);
  });

  it("describes only an application the viewer may see", async () => {
    const [sales] = await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.title, "Sales Lead")).limit(1);
    const [own] = (await hits("Noted", actor())).filter((hit) => hit.id === ids.Noted);
    expect(own!.context).toMatchObject({ status: "active", jobTitle: "Data Analyst" });
    await db.insert(applications).values({
      workspaceId: fx.workspaceId,
      candidateId: ids.Noted!,
      jobId: sales!.id,
      currentStageId: (await db.select({ stage: applications.currentStageId }).from(applications).where(eq(applications.candidateId, ids.Outside!)))[0]!.stage,
      appliedAt: new Date(Date.now() + 1000),
    });
    const after = (await hits("Noted", actor({ scope: SCOPED }))).find((hit) => hit.id === ids.Noted);
    expect(after!.context!.jobTitle).toBe("Data Analyst");
    expect(JSON.stringify(after)).not.toContain("Sales Lead");
  });

  it("returns nothing without candidates:view, and reads no notes for two letters", async () => {
    expect(await found("zephyrine", actor({ permissions: ["jobs:view"] }))).toEqual([]);
    await note(ids.Noted!, "qx");
    expect(await found("qx")).toEqual([]);
  });

  it("leaves the search other callers use as it was", async () => {
    const results = await searchWorkspaceForActor(actor(), "quorvex");
    expect(results.groups.candidates!.hits).toEqual([]);
    const named = await searchWorkspaceForActor(actor(), "Zephyrine");
    expect(Object.keys(named.groups.candidates!.hits[0]!)).not.toContain("context");
  });

  it("finds the same people in the candidate list", async () => {
    expect(await listed("quorvex")).toEqual([ids.Employed]);
    expect(await listed("marrowglass")).toEqual([ids.Parsed]);
  });

  it("rewrites the text after a change and never refills a wiped profile", async () => {
    const text = async (key: string) =>
      (await db.select({ text: candidates.searchText }).from(candidates).where(eq(candidates.id, ids[key]!)))[0]!.text;
    await db.insert(cronRuns).values({ job: JOB, runId: randomUUID(), status: "succeeded", durationMs: 1, counters: { searchTextUpdated: 1 } });
    await db.update(candidates).set({ skills: ["Brindlewick"] }).where(eq(candidates.id, ids.Skilled!));
    await db.update(candidateFiles).set({ parsedSkills: ["Fennelmark"] }).where(eq(candidateFiles.candidateId, ids.Parsed!));
    await db.update(candidates).set({ searchText: null, anonymizedAt: new Date() }).where(eq(candidates.id, ids.Employed!));

    const stamps = () =>
      db.select({ id: candidates.id, at: candidates.updatedAt }).from(candidates).where(eq(candidates.workspaceId, fx.workspaceId)).orderBy(candidates.id);
    const before = await stamps();

    await refreshCandidateSearchText(JOB);

    // The refresh is not an edit of the person.
    expect(await stamps()).toEqual(before);
    expect(await text("Skilled")).toBe("brindlewick");
    expect(await text("Parsed")).toBe("fennelmark");
    expect(await text("Employed")).toBeNull();
    expect(await found("quorvex")).toEqual([]);
    // Nothing is left to write here. The count is of the whole database, which
    // other test files write to at the same time.
    const versions = () =>
      db.execute(sql`select id, xmin::text as version from candidates where workspace_id = ${fx.workspaceId} order by id`);
    const settled = await versions();
    await refreshCandidateSearchText(JOB);
    expect([...(await versions())]).toEqual([...settled]);
  });

  it("fills the activity date in the same write as the text, once", async () => {
    const id = await person("Legacy", fx);
    const state = async () =>
      (await db.execute(sql`select xmin::text as version, updated_at = last_activity_at as recorded, search_text is null as missing from candidates where id = ${id}::uuid`))[0] as {
        version: string; recorded: boolean | null; missing: boolean;
      };
    await db.execute(sql`update candidates set search_text = null, last_activity_at = null, updated_at = now() + interval '1 day' where id = ${id}::uuid`);

    await refreshCandidateSearchText(JOB);

    const filled = await state();
    expect(filled).toMatchObject({ recorded: true, missing: false });
    await backfillCandidateActivity();
    expect((await state()).version).toBe(filled.version);
  });

  it("stops finding a removed resume or entry when the removal commits, with no cron", async () => {
    const id = await person("Removed", fx, {
      experienceEntries: [
        { id: "1", company: "Vellichor Works", title: "Keeper", startDate: null, endDate: null, current: null, location: null, description: null },
      ],
    });
    await db.insert(candidateFiles).values({
      workspaceId: fx.workspaceId,
      candidateId: id,
      fileName: "old.pdf",
      fileUrl: "synthetic/old.pdf",
      parsedSkills: ["Sonderling"],
    });
    await refreshCandidateSearchText(JOB);
    expect(await found("sonderling")).toEqual([id]);
    expect(await found("vellichor")).toEqual([id]);

    await db.transaction(async (tx) => {
      await tx.delete(candidateFiles).where(eq(candidateFiles.candidateId, id));
      await rewriteSearchText(tx, fx.workspaceId, [id]);
    });
    expect(await found("sonderling")).toEqual([]);

    await updateCandidateForApi({
      workspaceId: fx.workspaceId,
      actorUserId: fx.userId,
      candidateId: id,
      values: { experienceEntries: [] },
    });
    expect(await found("vellichor")).toEqual([]);
  });

  it("does not let another workspace rewrite, and a trashed person returns with what they hold", async () => {
    const id = await person("Binned", fx, { skills: ["Petrichor"] });
    await refreshCandidateSearchText(JOB);
    await db.transaction((tx) => rewriteSearchText(tx, other.workspaceId, [id]));
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, id));
    expect(await found("petrichor")).toEqual([]);
    expect(await listed("petrichor")).toEqual([]);

    await db.transaction(async (tx) => {
      await tx.update(candidates).set({ skills: ["Apricity"] }).where(eq(candidates.id, id));
      await rewriteSearchText(tx, fx.workspaceId, [id]);
    });
    await db.update(candidates).set({ deletedAt: null }).where(eq(candidates.id, id));
    expect(await found("petrichor")).toEqual([]);
    expect(await found("apricity")).toEqual([id]);
  });
});
