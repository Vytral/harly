import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  aiEvaluations,
  applicationStageHistory,
  applications,
  candidates,
  db,
  evaluationCriteria,
  evaluationCriterionResults,
  evaluationReviews,
  evaluationRubrics,
  interviewFeedbackRequests,
  scorecards,
  workspaceSettings,
} from "@harly/db";

import type { WorkspaceSearchActor } from "@/features/search/scope";
import { PERMISSIONS } from "@/features/workspaces/permissions";
import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

import { loadEvaluationMonitoring } from "./data";

vi.mock("server-only", () => ({}));

describe.skipIf(!runPipelineIntegration)("evaluation monitoring report (database)", () => {
  let fx: PipelineFixture;
  let admin: string;
  let rubricId: string;
  const people: { applicationId: string; candidateId: string }[] = [];

  const viewer = (extra: Partial<WorkspaceSearchActor> = {}): WorkspaceSearchActor => ({
    workspaceId: fx.workspaceId,
    userId: admin,
    permissions: PERMISSIONS,
    scope: { jobAccess: "all", departments: [], regions: [] },
    ...extra,
  });
  const report = (extra: Partial<WorkspaceSearchActor> = {}) => loadEvaluationMonitoring(viewer(extra), { jobId: fx.jobId });

  /** One evaluated person: `go` met or not, a private criterion without evidence. */
  async function person(index: number, met: boolean, score: number | null) {
    const [candidate] = await db
      .insert(candidates)
      .values({ workspaceId: fx.workspaceId, firstName: `P${index}`, lastName: "Example", email: `p${index}-${randomUUID().slice(0, 6)}@example.test` })
      .returning({ id: candidates.id });
    const [application] = await db
      .insert(applications)
      .values({ workspaceId: fx.workspaceId, candidateId: candidate!.id, jobId: fx.jobId, currentStageId: fx.stages.applied!.id })
      .returning({ id: applications.id });
    const [evaluation] = await db
      .insert(aiEvaluations)
      .values({
        workspaceId: fx.workspaceId, candidateId: candidate!.id, applicationId: application!.id, jobId: fx.jobId,
        rubricId, source: index < 6 ? "rules" : "ai", provider: "harly", modelId: "synthetic", score,
        evidenceCoverage: 50, recommendation: met ? "yes" : "no", summary: "s",
        evaluationMetadataSnapshot: index < 6 ? { aiFellBack: true } : {},
      })
      .returning({ id: aiEvaluations.id });
    await db.insert(evaluationCriterionResults).values([
      { evaluationId: evaluation!.id, criterionKey: "go", label: "Go", status: met ? "met" : "not_met", weight: 1 },
      { evaluationId: evaluation!.id, criterionKey: "secret", label: "PRIVATE-CRITERION", status: "insufficient_evidence", weight: 1 },
    ]);
    people.push({ applicationId: application!.id, candidateId: candidate!.id });
  }

  beforeAll(async () => {
    fx = await createPipelineFixture();
    admin = await addMember(fx.workspaceId, "admin", "mon-admin");
    const [rubric] = await db
      .insert(evaluationRubrics)
      .values({ workspaceId: fx.workspaceId, jobId: fx.jobId, version: 1, status: "published", configHash: "m1", publishedAt: new Date("2026-02-01") })
      .returning({ id: evaluationRubrics.id });
    rubricId = rubric!.id;
    await db.insert(evaluationCriteria).values([
      { rubricId, key: "go", label: "Runs Go", type: "skill", importance: "required", weight: 1, position: 0 },
      { rubricId, key: "secret", label: "PRIVATE-CRITERION", type: "skill", importance: "preferred", weight: 1, position: 1, isPrivate: true },
    ]);
    // Twelve met with a high score, six not met with a low one, two without a score.
    for (let i = 0; i < 12; i++) await person(i, true, 85);
    for (let i = 12; i < 18; i++) await person(i, false, 30);
    for (let i = 18; i < 20; i++) await person(i, false, null);
    // The first six met reached an interview.
    await db.insert(applicationStageHistory).values(
      people.slice(0, 6).map((p) => ({ workspaceId: fx.workspaceId, applicationId: p.applicationId, fromStageId: fx.stages.applied!.id, toStageId: fx.stages.interview!.id })),
    );
    // Panel: agrees on five met, disagrees on five others.
    await db.insert(scorecards).values(
      people.slice(0, 10).map((p, i) => ({
        workspaceId: fx.workspaceId, candidateId: p.candidateId, applicationId: p.applicationId, authorId: admin,
        rating: "mixed" as const, rubricId, criteria: [{ key: "go", label: "Runs Go", rating: i < 5 ? 4 : 1 }],
      })),
    );
    // Five verdicts confirmed and five lowered; only the last review of one counts.
    await db.insert(evaluationReviews).values([
      { workspaceId: fx.workspaceId, applicationId: people[0]!.applicationId, rubricId, criterionKey: "go", action: "override" as const, fromStatus: "met" as const, toStatus: "not_met" as const, createdAt: new Date("2026-03-01") },
      ...people.slice(0, 5).map((p) => ({ workspaceId: fx.workspaceId, applicationId: p.applicationId, rubricId, criterionKey: "go", action: "confirm" as const, fromStatus: "met" as const, toStatus: "met" as const, createdAt: new Date("2026-03-02") })),
      ...people.slice(5, 10).map((p) => ({ workspaceId: fx.workspaceId, applicationId: p.applicationId, rubricId, criterionKey: "go", action: "override" as const, fromStatus: "met" as const, toStatus: "partial" as const, createdAt: new Date("2026-03-02") })),
    ]);
  });

  afterAll(async () => {
    await db.delete(scorecards).where(eq(scorecards.workspaceId, fx.workspaceId));
    await fx?.cleanup();
    await removeUsers([admin]);
  });

  it("counts people by version and criterion", async () => {
    const result = await report();
    expect(result.versions).toEqual([
      expect.objectContaining({
        version: 1, evaluated: 20,
        // Two people without a score are not shown, and not as a share either.
        noScoreShare: null, averageCoverage: 50, agreementShare: 50, overrideShare: 50,
        rulesShare: 30, fallbackShare: 30,
        // Over both criteria: 20 of 40 verdicts.
        insufficientShare: 50,
      }),
    ]);
    const detail = result.selected!.detail!;
    // Bands 0-19 … 80-100, none: the two without a score take the next smallest with them.
    expect(detail.scores).toEqual([0, null, 0, 0, 12, null]);
    expect(detail.criteria.map((c) => [c.label, c.verdicts, c.reviews, c.agreementShare])).toEqual([
      ["Runs Go", [12, 0, 8, 0, 0], [5, 0, 5, 0], 50],
      ["PRIVATE-CRITERION", [0, 0, 0, 20, 0], [0, 0, 0, 0], null],
    ]);
    expect(detail.recommendations).toEqual([
      { value: "strong_yes", people: 0, advancedShare: null },
      { value: "yes", people: 12, advancedShare: 50 },
      { value: "maybe", people: 0, advancedShare: null },
      { value: "no", people: 8, advancedShare: 0 },
      { value: "needs_information", people: 0, advancedShare: null },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/P1\b|Example|applicationId|candidateId/);
  });

  it("leaves private criteria out for who may not read them, in every figure", async () => {
    const result = await report({ permissions: ["reports:read"] });
    expect(JSON.stringify(result)).not.toContain("PRIVATE-CRITERION");
    expect(result.versions[0]!.insufficientShare).toBe(0);
  });

  it("leaves out what blind feedback holds from the viewer", async () => {
    await db.insert(workspaceSettings).values({ organizationId: fx.workspaceId, blindFeedbackStrict: true })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { blindFeedbackStrict: true } });
    await db.insert(interviewFeedbackRequests).values(
      people.slice(12, 17).map((p) => ({ workspaceId: fx.workspaceId, applicationId: p.applicationId, userId: admin, dueAt: new Date() })),
    );
    const result = await report();
    expect(result.heldBack).toBe(5);
    expect(result.versions[0]!.evaluated).toBe(15);
    await db.delete(interviewFeedbackRequests).where(eq(interviewFeedbackRequests.workspaceId, fx.workspaceId));
    await db.update(workspaceSettings).set({ blindFeedbackStrict: false }).where(eq(workspaceSettings.organizationId, fx.workspaceId));
  });

  it("shows nothing of a version with fewer than five people", async () => {
    const other = await fx.addJob();
    const [rubric] = await db
      .insert(evaluationRubrics)
      .values({ workspaceId: fx.workspaceId, jobId: other.jobId, version: 1, status: "published", configHash: "m2" })
      .returning({ id: evaluationRubrics.id });
    for (const p of people.slice(0, 4)) {
      const [application] = await db
        .insert(applications)
        .values({ workspaceId: fx.workspaceId, candidateId: p.candidateId, jobId: other.jobId, currentStageId: other.stages.applied!.id })
        .returning({ id: applications.id });
      await db.insert(aiEvaluations).values({
        workspaceId: fx.workspaceId, candidateId: p.candidateId, applicationId: application!.id, jobId: other.jobId,
        rubricId: rubric!.id, source: "ai", provider: "harly", modelId: "synthetic", score: 90, recommendation: "yes", summary: "s",
      });
    }
    const result = await loadEvaluationMonitoring(viewer(), { jobId: other.jobId });
    expect(result.versions).toEqual([
      expect.objectContaining({ version: 1, evaluated: null, averageCoverage: null, rulesShare: null }),
    ]);
    expect(result.selected!.detail).toBeNull();
  });

  it("never reads another workspace's job or one outside the role's jobs", async () => {
    const limited = await report({ scope: { jobAccess: "assigned", departments: [], regions: [] } });
    expect(limited).toMatchObject({ jobs: [], jobId: null, versions: [], selected: null });
    const foreign = await createPipelineFixture();
    try {
      const result = await loadEvaluationMonitoring(viewer({ workspaceId: foreign.workspaceId }), { jobId: fx.jobId });
      expect(result).toMatchObject({ jobs: [], versions: [] });
    } finally {
      await foreign.cleanup();
    }
  });
});
