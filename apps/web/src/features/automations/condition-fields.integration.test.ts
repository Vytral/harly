import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import {
  aiEvaluations,
  applications,
  applicationStageHistory,
  interviews,
  candidates,
  candidateTags,
  db,
  jobs,
  jobStages,
  member,
  user,
  workflowDefinitions,
  workflowDrafts,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

import { matchesTriggerFilter, evaluateConditions, loadConditionContext } from "./conditions";
import { WORKFLOW_TEMPLATES } from "./__fixtures__/starter-templates";
import {
  approveDraft,
  createWorkflowWithDraft,
  publishDraft,
  requestDraftApproval,
  saveWorkflowDraft,
} from "./definition/service";
import { legacyToGraph } from "./definition/legacy-adapter";
import type { ConditionNode, LeafCondition, Operator } from "./schema";

vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

const leaf = (id: string, op: Operator, value: LeafCondition["value"]): LeafCondition => {
  const dot = id.indexOf(".");
  return {
    type: "leaf",
    field: { kind: id.slice(0, dot), path: id.slice(dot + 1) } as LeafCondition["field"],
    op,
    value,
  };
};

describe.skipIf(!runPipelineIntegration)("automation condition fields", { timeout: 30_000 }, () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  let applicationId: string;
  let candidateId: string;
  const reviewerId = `reviewer-${crypto.randomUUID()}`;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    ({ applicationId, candidateId } = await fx.addApplication({
      stageId: fx.stages.screening!.id,
    }));
    await db.update(candidates).set({ location: "Berlin" }).where(eq(candidates.id, candidateId));
    await db.update(applications).set({ source: "LinkedIn" }).where(eq(applications.id, applicationId));
    await db.update(jobs).set({ experienceLevel: "Junior" }).where(eq(jobs.id, fx.jobId));
    await db.insert(candidateTags).values([
      { workspaceId: fx.workspaceId, candidateId, label: "vip" },
      // A row of another workspace pointing at this candidate must not load.
      { workspaceId: other.workspaceId, candidateId, label: "foreign" },
    ]);
    await db.insert(aiEvaluations).values({
      workspaceId: fx.workspaceId,
      candidateId,
      applicationId,
      jobId: fx.jobId,
      provider: "synthetic",
      modelId: "synthetic",
      score: 85,
      recommendation: "yes",
      summary: "Synthetic",
    });
    const now = new Date();
    await db.insert(user).values({
      id: reviewerId,
      name: "Fixture reviewer",
      email: `${reviewerId}@example.test`,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(member).values({
      id: `member-${reviewerId}`,
      organizationId: fx.workspaceId,
      userId: reviewerId,
      role: "owner",
      createdAt: now,
      updatedAt: now,
    });
  });
  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
    await db.delete(user).where(eq(user.id, reviewerId));
  });

  const load = (overrides: { applicationId?: string | null; workspaceId?: string } = {}) =>
    loadConditionContext({
      workspaceId: fx.workspaceId,
      applicationId,
      candidateId,
      trigger: { toStageName: "Screening", toStageKind: "screening" },
      ...overrides,
    });

  const matches = async (node: ConditionNode) =>
    evaluateConditions([node], await load()).matched;

  it("answers every builder preset from stored data", async () => {
    const [job] = await db.select().from(jobs).where(eq(jobs.id, fx.jobId));
    for (const node of [
      leaf("application.source", "eq", "linkedin"),
      leaf("job.title", "eq", job!.title),
      leaf("application.stageKind", "eq", "screening"),
      leaf("application.stageKind", "in", ["screening", "interview"]),
      leaf("application.currentStageId", "eq", fx.stages.screening!.id),
      leaf("candidate.tagLabels", "includes", "VIP"),
      leaf("candidate.tagLabels", "match_any", ["vip"]),
      leaf("ai.score", "gte", 75),
      leaf("candidate.location", "contains", "ber"),
      leaf("candidate.firstName", "is_set", null),
      leaf("job.experienceLevel", "eq", "junior"),
    ]) {
      expect(await matches(node), JSON.stringify(node)).toBe(true);
    }
  });

  it("does not match the old field paths", async () => {
    for (const node of [
      leaf("application.stage", "eq", "Screening"),
      leaf("candidate.tags", "includes", "vip"),
      leaf("candidate.source", "eq", "LinkedIn"),
      leaf("job.seniority", "eq", "junior"),
    ]) {
      expect(await matches(node), JSON.stringify(node)).toBe(false);
    }
  });

  it("decides a stage by its kind, not its name, and classifies rows without one", async () => {
    const id = fx.stages.screening!.id;
    await db.update(jobStages).set({ name: "Phone call" }).where(eq(jobStages.id, id));
    expect((await load()).application?.stageKind).toBe("screening");
    await db.update(jobStages).set({ name: "Screening", kind: null }).where(eq(jobStages.id, id));
    expect((await load()).application?.stageKind).toBe("screening");
    await db.update(jobStages).set({ kind: "screening" }).where(eq(jobStages.id, id));
  });

  it("loads tags inside the workspace, with or without an application", async () => {
    expect((await load()).candidate?.tagLabels).toEqual(["vip"]);
    expect((await load({ applicationId: null })).candidate?.tagLabels).toEqual(["vip"]);
    const foreign = await load({ workspaceId: other.workspaceId });
    expect(foreign.candidate).toBeNull();
    expect(foreign.application).toBeNull();
  });

  it("runs every starter template against a loaded context", async () => {
    const context = await load();
    const results = Object.fromEntries(
      WORKFLOW_TEMPLATES.map((template) => [
        template.id,
        evaluateConditions((template.build().conditions ?? []) as ConditionNode[], context).matched,
      ]),
    );
    expect(results).toEqual({
      "notify-slack-on-apply": true,
      // Needs a score under 40; this application has 85.
      "review-low-match-juniors": false,
      "screening-task-on-stage": true,
      "tag-vip-candidates": true,
      "note-on-reject": true,
      "interview-prep-task": true,
      "notify-hire": true,
      "tag-new-candidate": true,
    });
    // The stage's kind decides, whatever the stage is called.
    const { filter } = WORKFLOW_TEMPLATES.find((t) => t.id === "screening-task-on-stage")!.build().trigger;
    expect(matchesTriggerFilter(filter, { toStageKind: "screening", toStageName: "Llamada" })).toBe(true);
    expect(matchesTriggerFilter(filter, { toStageKind: "interview", toStageName: "Phone screen" })).toBe(false);
    await db.update(aiEvaluations).set({ score: 20 }).where(eq(aiEvaluations.applicationId, applicationId));
    const lowScore = WORKFLOW_TEMPLATES.find((t) => t.id === "review-low-match-juniors")!.build();
    expect(evaluateConditions(lowScore.conditions as ConditionNode[], await load()).matched).toBe(true);
    await db.update(aiEvaluations).set({ score: 85 }).where(eq(aiEvaluations.applicationId, applicationId));
  });

  it("derives the time in the stage, upcoming interviews and the score status", async () => {
    const before = await load();
    expect(before.application?.daysInStage).toBe(0);
    expect(before.application?.hasUpcomingInterview).toBe(false);
    expect(before.ai?.scoreStatus).toBe("scored");

    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000 - 60_000);
    await db.update(applications).set({ createdAt: daysAgo(30) }).where(eq(applications.id, applicationId));
    await db.delete(applicationStageHistory).where(eq(applicationStageHistory.applicationId, applicationId));
    // No recorded move: the stage was entered when the application was created.
    expect((await load()).application?.daysInStage).toBe(30);
    await db.insert(applicationStageHistory).values([
      { workspaceId: fx.workspaceId, applicationId, toStageId: fx.stages.screening!.id, createdAt: daysAgo(12) },
      { workspaceId: fx.workspaceId, applicationId, toStageId: fx.stages.screening!.id, createdAt: daysAgo(6) },
    ]);
    expect((await load()).application?.daysInStage).toBe(6);
    expect(await matches(leaf("application.daysInStage", "gte", 6))).toBe(true);
    expect(await matches(leaf("application.appliedAt", "within_last", "1d"))).toBe(true);

    const interview = {
      applicationId,
      candidateId,
      jobId: fx.jobId,
      scheduledAt: daysAgo(-3),
    };
    await db.insert(interviews).values([
      { ...interview, workspaceId: fx.workspaceId, scheduledAt: daysAgo(1) },
      { ...interview, workspaceId: fx.workspaceId, status: "canceled" },
    ]);
    expect((await load()).application?.hasUpcomingInterview).toBe(false);
    await db.insert(interviews).values({ ...interview, workspaceId: fx.workspaceId });
    expect(await matches(leaf("application.hasUpcomingInterview", "eq", true))).toBe(true);

    const evaluation = eq(aiEvaluations.applicationId, applicationId);
    await db.update(aiEvaluations).set({ score: null }).where(evaluation);
    expect(await matches(leaf("ai.scoreStatus", "eq", "insufficient_evidence"))).toBe(true);
    expect(await matches(leaf("ai.score", "lt", 101))).toBe(false);
    await db.update(aiEvaluations).set({ score: 85 }).where(evaluation);

    const unevaluated = await fx.addApplication({ stageId: fx.stages.screening!.id });
    const fresh = await load({ applicationId: unevaluated.applicationId });
    expect(fresh.ai).toEqual({ scoreStatus: "not_evaluated" });
    // A candidate-only event has no application to have evaluated.
    expect((await load({ applicationId: null })).ai).toBeNull();
  });

  const values = (conditions: ConditionNode[]) => ({
    name: "Condition publish rules",
    enabled: true,
    trigger: { event: "application.created" as const },
    conditions,
    actions: [{ type: "add_tag" as const, config: { label: "seen" }, continueOnError: false }],
  });

  async function publish(id: string, revision: number) {
    const base = { workspaceId: fx.workspaceId, id, expectedRevision: revision };
    await requestDraftApproval({ ...base, requesterId: fx.userId });
    await approveDraft({ ...base, approverId: reviewerId });
    return publishDraft({ ...base, publisherId: reviewerId });
  }

  it("accepts a draft with a dead field but refuses to publish it", async () => {
    const draft = await createWorkflowWithDraft({
      workspaceId: fx.workspaceId,
      createdById: fx.userId,
      values: values([leaf("candidate.tags", "includes", "vip")]),
    });
    await expect(publish(draft.id, draft.draftRevision)).rejects.toMatchObject({
      details: [expect.objectContaining({ code: "conditionFieldReplaced" })],
    });
  });

  it("republishes a clause that is already live, and refuses a new one", async () => {
    const dead = leaf("candidate.tags", "includes", "vip");
    const draft = await createWorkflowWithDraft({
      workspaceId: fx.workspaceId,
      createdById: fx.userId,
      values: values([]),
    });
    await publish(draft.id, draft.draftRevision);
    // What a 0.6.4 installation holds: the clause is in the live definition.
    await db
      .update(workflowDefinitions)
      .set({ conditions: [dead], publishedVersionId: null })
      .where(eq(workflowDefinitions.id, draft.id));

    const edit = async (conditions: ConditionNode[]) => {
      const [current] = await db
        .select()
        .from(workflowDefinitions)
        .where(eq(workflowDefinitions.id, draft.id));
      const [row] = await db
        .select()
        .from(workflowDrafts)
        .where(eq(workflowDrafts.workflowId, draft.id));
      return saveWorkflowDraft({
        workspaceId: current!.workspaceId,
        id: draft.id,
        actorId: fx.userId,
        expectedRevision: row!.revision,
        patch: {},
        graph: legacyToGraph(values(conditions)),
      });
    };

    const kept = await edit([dead]);
    await expect(publish(draft.id, kept.draftRevision)).resolves.toMatchObject({ status: "published" });

    const added = await edit([dead, leaf("job.seniority", "is_set", null)]);
    await expect(publish(draft.id, added.draftRevision)).rejects.toMatchObject({
      details: [expect.objectContaining({ values: expect.objectContaining({ field: "job.seniority" }) })],
    });
  });
});
