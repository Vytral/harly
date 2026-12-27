import { randomUUID } from "node:crypto";

import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  applicationQuestions,
  customRoles,
  db,
  documentRequirements,
  evaluationRubrics,
  interviewKits,
  interviewTemplates,
  jobHiringTeam,
  jobStages,
  jobs,
  member,
  user,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));
const session = () => ({
  organization: { id: ctx.workspaceId, name: "Copies", slug: "copies" },
  user: { id: ctx.userId, email: `${ctx.userId}@example.test`, name: ctx.userId, image: null },
  membership: { id: "member", role: ctx.roleKey },
  role: ctx.roleKey,
  roleKey: ctx.roleKey,
  session: {},
});

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => session()),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));

import { saveDraft } from "@/features/evaluations/criteria";

import { STAGE_COPIED_COLUMNS } from "@/features/pipeline/stage-copy";

import { COPIED_JOB_COLUMNS, JOB_TABLES } from "./duplicate-coverage";
import { duplicateJob } from "./duplicate";

describe.skipIf(!runPipelineIntegration)("duplicating a job (database)", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  let templateId: string;
  const scoped = `scoped-${randomUUID().slice(0, 8)}`;
  const viewer = `viewer-${randomUUID().slice(0, 8)}`;

  const stagesOf = (jobId: string) =>
    db.select().from(jobStages).where(eq(jobStages.jobId, jobId)).orderBy(asc(jobStages.order));
  const jobCount = async () =>
    (await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.workspaceId, fx.workspaceId))).length;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    await db.insert(user).values(
      [scoped, viewer].map((id) => ({
        id,
        name: id,
        email: `${id}@example.test`,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    );
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: scoped,
      name: "Scoped",
      permissions: ["jobs:view", "jobs:create"],
      scope: { jobAccess: "assigned", departments: [], regions: [] },
    });
    await db.insert(member).values(
      [
        [fx.userId, "owner"],
        [scoped, scoped],
        [viewer, "viewer"],
      ].map(([userId, role]) => ({
        id: `member-${userId}`,
        organizationId: fx.workspaceId,
        userId: userId!,
        role: role!,
        createdAt: new Date(),
      })),
    );
    const [template] = await db
      .insert(interviewTemplates)
      .values({ workspaceId: fx.workspaceId, name: "Panel", rules: {} as never })
      .returning({ id: interviewTemplates.id });
    templateId = template!.id;

    await db
      .update(jobs)
      .set({
        sector: "Software",
        experienceLevel: "senior",
        education: "degree",
        evaluationMode: "strict",
        keywords: ["go"],
        salaryMin: 10,
        salaryMax: 20,
        currency: "EUR",
        salaryPeriod: "annual",
        officeAddress: "Synthetic street 1",
        officeLat: 1.5,
        officeLng: 2.5,
        officePhotos: [],
        jobLocationCountry: "ES",
        jobLocationRegion: "MD",
        remoteEligibleCountries: ["ES"],
        openings: 3,
        validThrough: new Date(Date.now() + 86_400_000),
        applicationConfig: {
          questions: [{ id: "why", label: "Why?", type: "textarea", required: true, minLength: 10, placeholder: "Tell us" }],
        },
        boardConfig: { accentColor: "#123456" },
        stageEmailMode: "never",
        interviewTemplateId: templateId,
      })
      .where(eq(jobs.id, fx.jobId));
    const screening = fx.stages.screening!.id;
    await db
      .update(jobStages)
      .set({
        publicName: "First look",
        color: "#000000",
        slaDays: 4,
        emailConfig: { candidateUpdatesEnabled: false },
        emailMode: "ask",
        teamNotice: { owner: true, team: false, userIds: [viewer] },
        candidateNextStep: "We read it",
        candidateResponseDays: 5,
        interviewTemplateId: templateId,
      })
      .where(eq(jobStages.id, screening));
    // A retired stage, with a kit that must stay behind.
    const [retired] = await db
      .insert(jobStages)
      .values({ workspaceId: fx.workspaceId, jobId: fx.jobId, name: "Old", order: 99, archivedAt: new Date() })
      .returning({ id: jobStages.id });
    await db.insert(interviewKits).values([
      { workspaceId: fx.workspaceId, jobId: fx.jobId, stageId: null, name: "Default kit" },
      { workspaceId: fx.workspaceId, jobId: fx.jobId, stageId: screening, name: "Screen kit", intro: "Hello" },
      { workspaceId: fx.workspaceId, jobId: fx.jobId, stageId: retired!.id, name: "Retired kit" },
    ]);
    await db.insert(applicationQuestions).values({
      workspaceId: fx.workspaceId,
      jobId: fx.jobId,
      key: "why",
      label: "Why?",
      type: "textarea",
      required: true,
      minLength: 10,
      placeholder: "Tell us",
      options: [],
      order: 1,
    });
    await db.insert(documentRequirements).values([
      { workspaceId: fx.workspaceId, jobId: fx.jobId, stageId: screening, label: "Portfolio" },
      { workspaceId: fx.workspaceId, jobId: fx.jobId, stageId: null, label: "ID", required: false },
    ]);
    await db.insert(jobHiringTeam).values({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId: viewer });
    await fx.addApplication({ stageId: screening });
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.userId;
    await saveDraft(
      fx.jobId,
      [
        {
          key: "go",
          label: "Go",
          type: "skill",
          importance: "preferred",
          weight: 1,
          aliases: [],
          minimumValue: null,
          isKnockout: false,
          excluded: false,
          description: "internal guidance",
          isPrivate: true,
          assessedIn: "both",
          anchors: null,
          questionKey: "why",
        },
      ] as never,
      null,
    );
  });

  beforeEach(() => {
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.userId;
    ctx.roleKey = "owner";
  });

  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
    await db.delete(user).where(sql`${user.id} in (${scoped}, ${viewer})`);
  });

  it("copies every setting with new ids, and leaves people and publication behind", async () => {
    const result = await duplicateJob({ jobId: fx.jobId, source: "dashboard" });
    if (!result.ok) throw new Error(result.code);
    const [source] = await db.select().from(jobs).where(eq(jobs.id, fx.jobId));
    const [copy] = await db.select().from(jobs).where(eq(jobs.id, result.job.id));
    for (const column of COPIED_JOB_COLUMNS) {
      // The form config is rewritten in its normalized shape.
      if (column === "applicationConfig") continue;
      expect(copy![column], column).toEqual(source![column]);
    }
    expect(copy).toMatchObject({ status: "draft", publishedAt: null, validThrough: null, createdById: fx.userId });

    const from = (await stagesOf(fx.jobId)).filter((stage) => !stage.archivedAt);
    const to = await stagesOf(copy!.id);
    expect(to).toHaveLength(from.length);
    for (const [index, stage] of to.entries()) {
      for (const column of STAGE_COPIED_COLUMNS) {
        expect(stage[column], `${stage.name} ${column}`).toEqual(from[index]![column]);
      }
      expect(stage.id).not.toBe(from[index]!.id);
    }
    const screening = to.find((stage) => stage.kind === "screening")!;
    expect(screening.teamNotice).toEqual({ owner: true, team: false, userIds: [viewer] });

    const kits = await db.select().from(interviewKits).where(eq(interviewKits.jobId, copy!.id));
    expect(kits.map((kit) => [kit.name, kit.stageId]).sort()).toEqual([
      ["Default kit", null],
      ["Screen kit", screening.id],
    ]);
    const documents = await db.select().from(documentRequirements).where(eq(documentRequirements.jobId, copy!.id));
    expect(documents.map((row) => [row.label, row.stageId, row.required]).sort()).toEqual([
      ["ID", null, false],
      ["Portfolio", screening.id, true],
    ]);
    const questions = await db.select().from(applicationQuestions).where(eq(applicationQuestions.jobId, copy!.id));
    expect(questions).toMatchObject([{ key: "why", required: true, minLength: 10, placeholder: "Tell us" }]);

    const rubrics = await db.query.evaluationRubrics.findMany({ where: eq(evaluationRubrics.jobId, copy!.id) });
    expect(rubrics).toMatchObject([{ status: "draft", version: 1 }]);
    const criteria = (await db.execute(
      sql`select key, is_private, description, question_key from evaluation_criteria where rubric_id = ${rubrics[0]!.id}`,
    )) as unknown as Array<Record<string, unknown>>;
    expect([...criteria]).toEqual([
      { key: expect.stringMatching(/^(go|private-)/), is_private: true, description: "internal guidance", question_key: "why" },
    ]);

    const team = await db.select().from(jobHiringTeam).where(eq(jobHiringTeam.jobId, copy!.id));
    expect(team.map((row) => row.userId)).toEqual([fx.userId]);
    // Each table declared as copied has rows on the copy, and no other has any but the team.
    for (const [table, copied] of Object.entries(JOB_TABLES)) {
      if (table === "job_hiring_team") continue;
      const [row] = (await db.execute(
        sql`select exists (select 1 from ${sql.identifier(table)} where ${sql.identifier(
          table === "application_stage_history" ? "to_stage_id" : table === "scorecards" ? "stage_id" : "job_id",
        )} ${table === "application_stage_history" || table === "scorecards" ? sql`in (select id from job_stages where job_id = ${copy!.id})` : sql`= ${copy!.id}`}) as found`,
      )) as unknown as Array<{ found: boolean }>;
      expect(row!.found, table).toBe(copied === true);
    }
  });

  it("keeps the text of a job written before content sections", async () => {
    const legacy = await fx.addJob();
    await db.update(jobs).set({ requirements: "Synthetic requirement" }).where(eq(jobs.id, legacy.jobId));
    const result = await duplicateJob({ jobId: legacy.jobId, source: "dashboard" });
    if (!result.ok) throw new Error(result.code);
    const [copy] = await db.select().from(jobs).where(eq(jobs.id, result.job.id));
    expect(copy!.contentSections).toMatchObject([{ title: "Requirements", body: "Synthetic requirement" }]);
  });

  it("leaves nothing behind when a part of the copy fails", async () => {
    const before = await jobCount();
    await db.execute(sql`
      create function rec10_refuse_kit() returns trigger language plpgsql as $$
      begin if new.name = 'Screen kit' then raise exception 'refused'; end if; return new; end $$
    `);
    await db.execute(
      sql`create trigger rec10_refuse_kit before insert on interview_kits for each row execute function rec10_refuse_kit()`,
    );
    try {
      await expect(duplicateJob({ jobId: fx.jobId, source: "dashboard" })).rejects.toThrow();
    } finally {
      await db.execute(sql`drop trigger rec10_refuse_kit on interview_kits`);
      await db.execute(sql`drop function rec10_refuse_kit()`);
    }
    expect(await jobCount()).toBe(before);
  });

  it("needs permission to create and access to the original", async () => {
    const before = await jobCount();
    ctx.userId = viewer;
    ctx.roleKey = "viewer";
    await expect(duplicateJob({ jobId: fx.jobId, source: "dashboard" })).rejects.toThrow();
    // May create jobs, but is not on this one's team.
    ctx.userId = scoped;
    ctx.roleKey = scoped;
    await db.delete(jobHiringTeam).where(and(eq(jobHiringTeam.jobId, fx.jobId), eq(jobHiringTeam.userId, scoped)));
    expect(await duplicateJob({ jobId: fx.jobId, source: "dashboard" })).toEqual({ ok: false, code: "jobNotFound" });
    expect(await jobCount()).toBe(before);
  });

  it("never copies another workspace's job", async () => {
    expect(await duplicateJob({ jobId: other.jobId, source: "dashboard" })).toEqual({ ok: false, code: "jobNotFound" });
  });
});
