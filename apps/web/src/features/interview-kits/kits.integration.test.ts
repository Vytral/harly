import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  aiEvaluations,
  candidatePortalNotifications,
  customRoles,
  db,
  domainEventOutbox,
  emailOutbox,
  evaluationCriterionResults,
  interviewKits,
  interviews,
  interviewTemplates,
  jobHiringTeam,
  scorecards,
  workspaceSettings,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { createCanary, expectNoCanary } from "@/test-support/secrecy-canary";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner", ai: false }));
const ai = vi.hoisted(() => ({ generateText: vi.fn() }));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/server/webhooks/dispatch", () => ({ dispatchDueWebhooks: vi.fn(async () => undefined) }));
vi.mock("@/lib/ai/config", () => ({
  getWorkspaceAiConfig: vi.fn(async () =>
    ctx.ai ? { provider: "openai", modelId: "fake", apiKey: "test" } : null,
  ),
}));
vi.mock("@/lib/ai/registry", () => ({ getModel: () => ({ fake: true }) }));
vi.mock("@/lib/ai/usage", () => ({ recordAiUsage: vi.fn() }));
vi.mock("ai", async (original) => ({
  ...(await original<typeof import("ai")>()),
  generateText: ai.generateText,
}));
vi.mock("@/features/workspaces/context", () => {
  const context = async () => ({
    organization: { id: ctx.workspaceId, name: "Kits", slug: "kits" },
    user: { id: ctx.userId, email: `${ctx.userId}@example.test`, name: ctx.userId, image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  });
  return { getWorkspaceContext: vi.fn(context), getWorkspaceContextOrNull: vi.fn(context) };
});

import { getCriteria, publishDraft, saveDraft } from "@/features/evaluations/criteria";
import { getScorecardSetupAction } from "@/features/evaluations/scorecard-actions";
import { createInterview } from "@/features/interviews/lifecycle";
import { buildCandidateDataExport } from "@/features/privacy/candidate-export";
import { createScorecardForApi } from "@/features/scorecards/service";

import {
  aiSuggestions,
  deleteKit,
  getKitEditor,
  librarySuggestions,
  loadInterviewKit,
  saveKit,
} from "./service";

const INTRO = createCanary("intro");
const QUESTION = createCanary("question");

describe.skipIf(!runPipelineIntegration)("interview kits", () => {
  let fx: InterviewFixture;
  let other: InterviewFixture;
  /** May read criteria; owes feedback on the interview. */
  let panelist: string;
  /** No jobs:view. */
  let outsider: string;
  /** Interviewer role, not on the job. */
  let stranger: string;
  let interviewId: string;
  let technicalType: string;
  let cultureType: string;
  let keys: { design: string; values: string; stamina: string };
  const roles = new Map<string, string>();

  const actAs = (userId: string) =>
    Object.assign(ctx, { workspaceId: fx.workspaceId, userId, roleKey: roles.get(userId) });

  async function add(role: string, onJob = true) {
    const id = await fx.addMember({ role });
    roles.set(id, role);
    if (onJob) {
      await db
        .insert(jobHiringTeam)
        .values({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId: id, role: "interviewer" });
    }
    return id;
  }

  async function publish(labels: Array<{ label: string; isPrivate?: boolean; description?: string }>) {
    actAs(fx.userId);
    const current = await getCriteria(fx.jobId);
    const draft = await saveDraft(
      fx.jobId,
      labels.map((item) => ({
        type: "skill" as const,
        importance: "preferred" as const,
        weight: 50,
        aliases: [],
        anchors: { "4": `Anchor for ${item.label}` },
        ...item,
      })),
      current.draft?.updatedAt ?? null,
    );
    await publishDraft(fx.jobId, { expectedUpdatedAt: draft.updatedAt });
    return (await getCriteria(fx.jobId)).published!;
  }

  const item = (criterionKey: string, questions: string[] = [], interviewTypeIds: string[] = []) => ({
    criterionKey,
    questions,
    interviewTypeIds,
    minutes: 10,
  });

  beforeAll(async () => {
    fx = await createInterviewFixture();
    other = await createInterviewFixture();
    roles.set(fx.userId, "owner");
    actAs(fx.userId);
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: "outsider",
      name: "Outsider",
      permissions: ["candidates:view", "interviews:feedback"],
    });
    await db.insert(workspaceSettings).values({ organizationId: fx.workspaceId }).onConflictDoNothing();
    panelist = await add("interviewer");
    outsider = await add("outsider");
    stranger = await add("interviewer", false);
    const rules = {} as never;
    [technicalType, cultureType] = (
      await db
        .insert(interviewTemplates)
        .values(["Technical", "Culture"].map((name) => ({ workspaceId: fx.workspaceId, name, rules })))
        .returning({ id: interviewTemplates.id })
    ).map((row) => row.id) as [string, string];
    await publish([
      { label: "Public systems design" },
      { label: "Team values" },
      { label: "Private stamina", isPrivate: true, description: "Private guidance about night shifts" },
    ]);
    const editor = await getKitEditor(fx.jobId);
    const byLabel = new Map(editor.criteria.map((criterion) => [criterion.label, criterion.key]));
    keys = {
      design: byLabel.get("Public systems design")!,
      values: byLabel.get("Team values")!,
      stamina: byLabel.get("Private stamina")!,
    };
    const [interview] = await db
      .insert(interviews)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: fx.applicationId,
        candidateId: fx.candidateId,
        jobId: fx.jobId,
        interviewerId: panelist,
        scheduledAt: new Date(Date.now() - 86_400_000),
        status: "completed",
      })
      .returning({ id: interviews.id });
    interviewId = interview!.id;
  });
  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
  });

  const save = (over: Partial<Parameters<typeof saveKit>[1]> = {}) =>
    saveKit(fx.jobId, {
      stageId: null,
      intro: INTRO,
      expectedUpdatedAt: null,
      items: [
        item(keys.design, [QUESTION, "How do you handle private stamina on call?"]),
        item(keys.values, ["Tell me about a disagreement."], [cultureType]),
        item(keys.stamina, ["How was your last on-call week?"]),
      ],
      ...over,
    });

  it("refuses members who may not edit the job, other workspaces and unknown references", async () => {
    actAs(panelist);
    await expect(save()).rejects.toThrow();
    await expect(deleteKit(fx.jobId, null)).rejects.toThrow();
    await expect(librarySuggestions(fx.jobId)).rejects.toThrow();
    actAs(outsider);
    await expect(getKitEditor(fx.jobId)).rejects.toThrow();
    Object.assign(ctx, { workspaceId: other.workspaceId, userId: other.userId, roleKey: "owner" });
    await expect(getKitEditor(fx.jobId)).rejects.toThrow();
    await expect(loadInterviewKit(interviewId)).rejects.toThrow();
    actAs(stranger);
    await expect(loadInterviewKit(interviewId)).rejects.toThrow();

    actAs(fx.userId);
    await expect(save({ stageId: other.stages.interview!.id })).rejects.toMatchObject({ code: "not_found" });
    await expect(save({ items: [item("nope")] })).rejects.toMatchObject({ code: "invalid" });
    await expect(save({ items: [item(keys.design, [], [randomUUID()])] })).rejects.toMatchObject({
      code: "invalid",
    });
    expect(await db.select().from(interviewKits).where(eq(interviewKits.jobId, fx.jobId))).toEqual([]);
  });

  it("keeps one kit when two people save at once, and refuses a stale save", async () => {
    actAs(fx.userId);
    const results = await Promise.allSettled([save(), save()]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: { code: "conflict" } });
    expect(await db.select().from(interviewKits).where(eq(interviewKits.jobId, fx.jobId))).toHaveLength(1);
    const [kit] = (await getKitEditor(fx.jobId)).kits;
    await expect(save({ expectedUpdatedAt: null })).rejects.toMatchObject({ code: "conflict" });
    await save({ expectedUpdatedAt: kit!.updatedAt });
  });

  it("shows a member without jobs:view no private criterion, guidance or question that repeats one", async () => {
    actAs(outsider);
    const view = (await loadInterviewKit(interviewId))!;
    expect(view.items.map((entry) => entry.key)).toEqual([keys.design, keys.values]);
    expect(view.items[0]!.questions).toEqual([QUESTION]);
    expect(JSON.stringify(view)).not.toMatch(/stamina|night shifts|on-call week|Anchor for/i);
    expect(view.intro).toBe(INTRO);

    actAs(panelist);
    const full = (await loadInterviewKit(interviewId))!;
    expect(full.items).toHaveLength(3);
    expect(full.items[0]!.questions).toHaveLength(2);
    expect(JSON.stringify(full.criteria)).toContain("Private guidance about night shifts");
    // The editor warns whoever filed the private wording under a public criterion.
    actAs(fx.userId);
    expect((await getKitEditor(fx.jobId)).revealing).toEqual(["How do you handle private stamina on call?"]);
  });

  it("narrows the kit to the interview type and prefers the stage's kit", async () => {
    actAs(fx.userId);
    const { jobStages } = await import("@harly/db");
    await db
      .update(jobStages)
      .set({ interviewTemplateId: technicalType })
      .where(eq(jobStages.id, fx.stages.interview!.id));
    expect((await loadInterviewKit(interviewId))!.items.map((entry) => entry.key)).toEqual([
      keys.design,
      keys.stamina,
    ]);
    await saveKit(fx.jobId, {
      stageId: fx.stages.interview!.id,
      intro: "Stage",
      expectedUpdatedAt: null,
      items: [item(keys.values)],
    });
    expect((await loadInterviewKit(interviewId))!.items.map((entry) => entry.key)).toEqual([keys.values]);
    await deleteKit(fx.jobId, fx.stages.interview!.id);
    await db.update(jobStages).set({ interviewTemplateId: null }).where(eq(jobStages.id, fx.stages.interview!.id));
  });

  it("never carries the score or others' feedback, and hides gaps from a panelist who owes feedback", async () => {
    const [evaluation] = await db
      .insert(aiEvaluations)
      .values({
        workspaceId: fx.workspaceId,
        candidateId: fx.candidateId,
        applicationId: fx.applicationId,
        jobId: fx.jobId,
        rubricId: (await getCriteria(fx.jobId)).published!.rubricId,
        provider: "test",
        modelId: "test",
        score: 87,
        recommendation: "yes",
        summary: "canary-summary",
      })
      .returning({ id: aiEvaluations.id });
    await db.insert(evaluationCriterionResults).values({
      workspaceId: fx.workspaceId,
      evaluationId: evaluation!.id,
      criterionKey: keys.design,
      label: "Public systems design",
      status: "insufficient_evidence",
      score: 0,
      weight: 50,
      confidence: 50,
      evidence: [],
    } as never);
    actAs(fx.userId);
    await createScorecardForApi({
      workspaceId: fx.workspaceId,
      actorUserId: fx.userId,
      values: {
        candidateId: fx.candidateId,
        applicationId: fx.applicationId,
        rating: "weak",
        comment: "canary-other-comment",
      },
    });

    const gapsFor = async (userId: string) => {
      actAs(userId);
      const view = (await loadInterviewKit(interviewId))!;
      expect(JSON.stringify(view)).not.toMatch(/canary-summary|canary-other-comment|"score"|"recommendation"/);
      return view.items.filter((entry) => entry.gap).map((entry) => entry.key);
    };
    const mode = (blindFeedbackEnabled: boolean) =>
      db
        .update(workspaceSettings)
        .set({ blindFeedbackEnabled })
        .where(eq(workspaceSettings.organizationId, fx.workspaceId));
    await mode(true);
    expect(await gapsFor(panelist)).toEqual([]);
    expect(await gapsFor(fx.userId)).toEqual([keys.design]);
    await mode(false);
    expect(await gapsFor(panelist)).toEqual([keys.design]);
    await mode(true);
  });

  it("keeps the version in use when new criteria are published, and notes land in the scorecard", async () => {
    const pinned = (await getCriteria(fx.jobId)).published!.rubricId;
    await publish([{ label: "Public systems design, renamed" }, { label: "Team values" }]);
    actAs(panelist);
    const view = (await loadInterviewKit(interviewId))!;
    expect(view.criteria!.rubricId).toBe(pinned);
    const setup = (await getScorecardSetupAction({ applicationId: fx.applicationId, interviewId }))!;
    expect(setup.criteria!.rubricId).toBe(pinned);
    await createScorecardForApi({
      workspaceId: fx.workspaceId,
      actorUserId: panelist,
      values: {
        candidateId: fx.candidateId,
        applicationId: fx.applicationId,
        interviewId,
        rating: "strong",
        rubricId: pinned,
        criteria: [{ key: keys.design, label: "x", rating: 3, note: "Drew the queue" }],
      },
    });
    const [card] = await db
      .select()
      .from(scorecards)
      .where(and(eq(scorecards.interviewId, interviewId), eq(scorecards.authorId, panelist)));
    expect(card).toMatchObject({
      rubricId: pinned,
      criteria: [{ key: keys.design, label: "Public systems design", rating: 3, note: "Drew the queue" }],
    });
    actAs(fx.userId);
    const editor = await getKitEditor(fx.jobId);
    expect(editor.kits[0]!.version).toBe(editor.version! - 1);
  });

  it("suggests the team's questions from jobs the member can open, never delicate ones", async () => {
    actAs(fx.userId);
    const elsewhere = await fx.addJob();
    const draft = await saveDraft(
      elsewhere.jobId,
      [{ type: "skill", importance: "preferred", weight: 50, aliases: [], label: "team values" }],
      null,
    );
    await publishDraft(elsewhere.jobId, { expectedUpdatedAt: draft.updatedAt });
    const theirs = (await getKitEditor(elsewhere.jobId)).criteria[0]!.key;
    await saveKit(elsewhere.jobId, {
      stageId: null,
      intro: "",
      expectedUpdatedAt: null,
      items: [item(theirs, ["When did you last change your mind?", "Do you have kids?"])],
    });
    const mine = (await getKitEditor(fx.jobId)).criteria.find((c) => c.label === "Team values")!.key;
    expect((await librarySuggestions(fx.jobId))[mine]).toEqual(["When did you last change your mind?"]);

    // A recruiter limited to assigned jobs, and not on the other one.
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: "assigned",
      name: "Assigned",
      permissions: ["jobs:view", "jobs:edit", "candidates:view"],
      scope: { jobAccess: "assigned", departments: [], regions: [] },
    });
    actAs(await add("assigned"));
    expect((await librarySuggestions(fx.jobId))[mine]).toEqual([]);
  });

  it("proposes questions with a model without saving anything, and drops delicate ones", async () => {
    actAs(fx.userId);
    await expect(aiSuggestions(fx.jobId)).rejects.toMatchObject({ code: "not_configured" });
    ctx.ai = true;
    const before = await db.select().from(interviewKits).where(eq(interviewKits.jobId, fx.jobId));
    const criteria = (await getKitEditor(fx.jobId)).criteria;
    ai.generateText.mockResolvedValue({
      usage: {},
      output: {
        items: [
          { key: criteria[0]!.key, questions: ["What did you build?", "How old are you?"] },
          { key: "invented", questions: ["x"] },
        ],
      },
    });
    expect(await aiSuggestions(fx.jobId)).toEqual({ [criteria[0]!.key]: ["What did you build?"] });
    expect(await db.select().from(interviewKits).where(eq(interviewKits.jobId, fx.jobId))).toEqual(before);
    ctx.ai = false;
  });

  it("puts nothing of the kit into what the candidate receives", async () => {
    actAs(fx.userId);
    const [kit] = (await getKitEditor(fx.jobId)).kits;
    const design = (await getKitEditor(fx.jobId)).criteria[0]!.key;
    await save({ expectedUpdatedAt: kit!.updatedAt, items: [item(design, [QUESTION])] });
    await createInterview(
      { workspaceId: fx.workspaceId, actorUserId: fx.userId, via: "dashboard" },
      {
        applicationId: fx.applicationId,
        candidateId: fx.candidateId,
        type: "technical",
        mode: "video",
        scheduledAt: new Date(Date.now() + 86_400_000),
        durationMins: 60,
        interviewerId: panelist,
      },
    );
    const where = <T extends { workspaceId: unknown }>(table: T) =>
      eq(table.workspaceId as never, fx.workspaceId);
    expectNoCanary(
      {
        email: await db.select().from(emailOutbox).where(where(emailOutbox)),
        portal: await db.select().from(candidatePortalNotifications).where(where(candidatePortalNotifications)),
        events: await db.select().from(domainEventOutbox).where(where(domainEventOutbox)),
        export: await buildCandidateDataExport({ workspaceId: fx.workspaceId, candidateId: fx.candidateId }),
      },
      [INTRO, QUESTION],
    );
  });
});
