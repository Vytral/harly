import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  aiEvaluationRevisions,
  aiEvaluations,
  aiUsageEvents,
  applications,
  candidateFiles,
  candidates,
  db,
  evaluationCriteria,
  evaluationCriterionResults,
  evaluationReviews,
  evaluationRubrics,
  hiringDecisions,
  jobs,
  scorecards,
  workspaceSettings,
} from "@harly/db";

import { mergeCandidates } from "@/features/candidates/merge";
import { anonymizeCandidateForRetention } from "@/features/candidates/retention";
import { getCandidateReviewDisclosure } from "@/features/compliance/disclosure";
import { buildCandidateDataExport } from "@/features/privacy/candidate-export";
import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

import { MATERIAL_CHANGED } from "@/lib/evaluation/score-facts";
import { refreshReviewedScore } from "./score-facts";

vi.mock("server-only", () => ({}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));

describe.skipIf(!runPipelineIntegration)("evaluation data over time (database)", () => {
  let fx: PipelineFixture;
  let admin: string;
  let secondJob: Awaited<ReturnType<PipelineFixture["addJob"]>>;
  let rubricId: string;

  async function person(values: Partial<typeof candidates.$inferInsert> = {}, jobId = fx.jobId, stageId = fx.stages.applied!.id) {
    const [candidate] = await db
      .insert(candidates)
      .values({
        workspaceId: fx.workspaceId,
        firstName: "Sam",
        lastName: "Sample",
        email: `p-${randomUUID().slice(0, 8)}@example.test`,
        ...values,
      })
      .returning({ id: candidates.id });
    const [application] = await db
      .insert(applications)
      .values({ workspaceId: fx.workspaceId, candidateId: candidate!.id, jobId, currentStageId: stageId })
      .returning({ id: applications.id });
    return { candidateId: candidate!.id, applicationId: application!.id, jobId };
  }
  type Person = Awaited<ReturnType<typeof person>>;

  /** Every kind of thing an evaluation leaves behind, with words to look for. */
  async function evaluate(who: Person, score = 82) {
    const [evaluation] = await db
      .insert(aiEvaluations)
      .values({
        workspaceId: fx.workspaceId,
        candidateId: who.candidateId,
        applicationId: who.applicationId,
        jobId: who.jobId,
        source: "ai",
        provider: "openai",
        modelId: "synthetic",
        score,
        recommendation: "yes",
        summary: "CANARY-summary",
        criteria: [],
      })
      .returning({ id: aiEvaluations.id });
    await db.insert(evaluationCriterionResults).values({
      evaluationId: evaluation!.id,
      criterionKey: "go",
      label: "Go",
      status: "met",
      weight: 1,
      evidence: "CANARY-quote",
    });
    await db.insert(evaluationReviews).values({
      workspaceId: fx.workspaceId,
      applicationId: who.applicationId,
      evaluationId: evaluation!.id,
      criterionKey: "go",
      action: "confirm",
      toStatus: "met",
      note: "CANARY-review-note",
      reviewerId: fx.userId,
    });
    await db.insert(hiringDecisions).values({
      workspaceId: fx.workspaceId,
      applicationId: who.applicationId,
      outcome: "do_not_proceed",
      rationale: "CANARY-rationale",
      snapshot: { note: "CANARY-snapshot" },
      decidedById: fx.userId,
    });
    await db.insert(scorecards).values({
      workspaceId: fx.workspaceId,
      candidateId: who.candidateId,
      applicationId: who.applicationId,
      authorId: fx.userId,
      rating: "mixed",
      comment: "CANARY-scorecard",
      criteria: [{ label: "Communication", rating: "strong", note: "CANARY-criterion-note" }],
    });
    return evaluation!.id;
  }

  const current = async (who: Person) =>
    (await db.select().from(aiEvaluations).where(eq(aiEvaluations.applicationId, who.applicationId)))[0];
  const file = (who: Person, contentHash: string, at: string) =>
    db.insert(candidateFiles).values({
      workspaceId: fx.workspaceId,
      candidateId: who.candidateId,
      fileName: "resume.pdf",
      fileUrl: `synthetic/${randomUUID()}.pdf`,
      contentHash,
      createdAt: new Date(at),
    });
  const merge = (survivor: Person, duplicate: Person) =>
    mergeCandidates({
      workspaceId: fx.workspaceId,
      actorUserId: admin,
      survivorId: survivor.candidateId,
      duplicateId: duplicate.candidateId,
    });

  beforeAll(async () => {
    fx = await createPipelineFixture();
    secondJob = await fx.addJob();
    admin = await addMember(fx.workspaceId, "admin", "eval-life");
    const [rubric] = await db
      .insert(evaluationRubrics)
      .values({ workspaceId: fx.workspaceId, jobId: fx.jobId, version: 1, status: "published", publishCriteria: true, configHash: "h" })
      .returning({ id: evaluationRubrics.id });
    rubricId = rubric!.id;
    await db.insert(evaluationCriteria).values([
      { rubricId, key: "go", label: "Go experience", type: "skill", importance: "required", weight: 1, position: 0, description: "PRIVATE-GUIDANCE" },
      { rubricId, key: "secret", label: "PRIVATE-LABEL", type: "skill", importance: "preferred", weight: 1, position: 1, isPrivate: true },
    ]);
  });

  afterAll(async () => {
    await db.delete(scorecards).where(eq(scorecards.workspaceId, fx.workspaceId));
    await fx?.cleanup();
    await removeUsers([admin]);
  });

  it("anonymizing leaves the figures and dates, and none of the words", async () => {
    const who = await person();
    await evaluate(who);
    await db.insert(aiUsageEvents).values({ workspaceId: fx.workspaceId, surface: "score", provider: "openai", modelId: "m", promptTokens: 10, completionTokens: 2 });
    await db.update(applications).set({ status: "rejected", rejectedAt: new Date("2020-01-01"), appliedAt: new Date("2020-01-01") }).where(eq(applications.id, who.applicationId));

    await anonymizeCandidateForRetention(who.candidateId, fx.workspaceId, 0);

    const left = await db.execute(sql`
      select 'ai_evaluations' as t from ai_evaluations x where x::text like '%CANARY%'
      union all select 'revisions' from ai_evaluation_revisions x where x::text like '%CANARY%'
      union all select 'results' from evaluation_criterion_results x where x::text like '%CANARY%'
      union all select 'reviews' from evaluation_reviews x where x::text like '%CANARY%'
      union all select 'decisions' from hiring_decisions x where x::text like '%CANARY%'
      union all select 'scorecards' from scorecards x where x::text like '%CANARY%'
      union all select 'activity' from activity_events x where x::text like '%CANARY%'
    `);
    expect([...left]).toEqual([]);
    const [card] = await db.select().from(scorecards).where(eq(scorecards.candidateId, who.candidateId));
    expect(card).toMatchObject({ rating: "mixed", authorId: fx.userId });
    expect(await db.select().from(evaluationReviews).where(eq(evaluationReviews.applicationId, who.applicationId))).toHaveLength(1);
    expect(await db.select().from(hiringDecisions).where(eq(hiringDecisions.applicationId, who.applicationId))).toMatchObject([{ outcome: "do_not_proceed" }]);
    expect(await db.select().from(aiUsageEvents).where(eq(aiUsageEvents.workspaceId, fx.workspaceId))).toHaveLength(1);
  });

  it("the candidate's own download holds no scorecard, review, decision or guidance", async () => {
    const who = await person();
    await evaluate(who);
    const data = JSON.stringify(await buildCandidateDataExport({ workspaceId: fx.workspaceId, candidateId: who.candidateId }));
    expect(data).toContain("CANARY-quote");
    for (const word of ["CANARY-review-note", "CANARY-rationale", "CANARY-snapshot", "CANARY-scorecard", "CANARY-criterion-note", "PRIVATE-GUIDANCE", MATERIAL_CHANGED]) {
      expect(data).not.toContain(word);
    }
  });

  it("a merge keeps a score only while what it was read from is what the person has", async () => {
    // Same profile and resume on both sides: nothing to retire.
    const a = await person({ skills: ["Go"], headline: "Engineer" });
    const b = await person({ skills: ["Go"], headline: "Engineer" }, secondJob.jobId, secondJob.stages.applied!.id);
    await file(a, "same", "2026-01-01");
    await file(b, "same", "2026-02-01");
    await evaluate(a);
    await evaluate(b, 40);
    await merge(a, b);
    expect((await current(a))!.score).toBe(82);
    expect((await current(b))!).toMatchObject({ score: 40, candidateId: a.candidateId });

    // The duplicate brings a newer resume and another skill: both no longer match.
    const c = await person({ skills: ["Go"] });
    const d = await person({ skills: ["Rust"] }, secondJob.jobId, secondJob.stages.applied!.id);
    await file(c, "old", "2026-01-01");
    await file(d, "new", "2026-02-01");
    const first = await evaluate(c);
    await evaluate(d, 40);
    await merge(c, d);
    for (const who of [c, d]) {
      expect((await current(who))!).toMatchObject({
        candidateId: c.candidateId,
        score: null,
        reviewedScore: null,
        recommendation: "needs_information",
        evaluationStatus: MATERIAL_CHANGED,
      });
    }
    // Reviewing a verdict afterwards does not bring the old number back.
    await db.transaction((tx) => refreshReviewedScore(tx, first));
    expect((await current(c))!.reviewedScore).toBeNull();
    const [earlier] = await db.select().from(aiEvaluationRevisions).where(eq(aiEvaluationRevisions.evaluationId, first));
    expect(earlier!.snapshot).toMatchObject({ score: 82, recommendation: "yes" });
    expect(await db.select().from(scorecards).where(eq(scorecards.candidateId, c.candidateId))).toHaveLength(2);
    expect(await db.select().from(evaluationReviews).where(and(eq(evaluationReviews.workspaceId, fx.workspaceId), eq(evaluationReviews.applicationId, d.applicationId)))).toHaveLength(1);
  });

  it("says how an application is reviewed, the same while a rejection is held", async () => {
    await db
      .insert(workspaceSettings)
      .values({
        organizationId: fx.workspaceId,
        careerPageConfig: {
          compliance: {
            notices: {
              aiInHiring: {
                enabled: true,
                text: "Second text",
                placement: "both",
                versions: [
                  { version: 1, enabled: true, text: "First text", since: null },
                  { version: 2, enabled: true, text: "Second text", since: "2026-06-01T00:00:00.000Z" },
                ],
              },
            },
          },
        },
      })
      .onConflictDoNothing();
    const who = await person();
    await db.update(applications).set({ appliedAt: new Date("2026-01-01") }).where(eq(applications.id, who.applicationId));
    const principal = { workspaceId: fx.workspaceId, candidateId: who.candidateId };

    const before = await getCandidateReviewDisclosure(principal, who.applicationId);
    expect(before).toEqual({
      notice: { text: "Second text", version: 2 },
      noticeWhenApplied: { text: "First text", version: 1 },
      publicCriteria: [{ label: "Go experience" }],
    });
    expect(JSON.stringify(before)).not.toContain("PRIVATE");

    await db.update(applications).set({ status: "rejected", rejectedAt: new Date() }).where(eq(applications.id, who.applicationId));
    expect(await getCandidateReviewDisclosure(principal, who.applicationId)).toEqual(before);

    const stranger = await person();
    expect(await getCandidateReviewDisclosure({ ...principal, candidateId: stranger.candidateId }, who.applicationId)).toBeNull();
    expect(await getCandidateReviewDisclosure({ ...principal, workspaceId: "other" }, who.applicationId)).toBeNull();
    // A job can switch the notice off for itself.
    await db.update(jobs).set({ applicationConfig: { compliance: { notices: { aiInHiring: false } } } }).where(eq(jobs.id, fx.jobId));
    expect((await getCandidateReviewDisclosure(principal, who.applicationId))!.notice).toBeNull();
  });
});
