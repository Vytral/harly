/** Human review: scope, blind feedback, concurrency, recompute and isolation. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "recruiter" }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: (fn: unknown) => fn }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), notFound: vi.fn() }));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: session.workspaceId, name: "Fixture" },
    user: { id: session.userId, email: "reviewer@example.test", name: "Reviewer" },
    membership: { id: "member", role: session.roleKey },
    role: session.roleKey,
    roleKey: session.roleKey,
    session: {},
  })),
}));
vi.mock("@/lib/ai/config", async () => {
  const fixture = await import("@/test-support/evaluation-fixture");
  return { getWorkspaceAiConfig: async () => fixture.FAKE_AI_CONFIG };
});
vi.mock("@/lib/ai/registry", async () => {
  const fixture = await import("@/test-support/evaluation-fixture");
  return { getModel: () => fixture.fakeLanguageModel() };
});
vi.mock("@/lib/resume/load-resume-text", async () => {
  const fixture = await import("@/test-support/evaluation-fixture");
  return { loadResumeDocument: async () => ({ text: fixture.RESUME_TEXT, document: null }) };
});

import { eq } from "drizzle-orm";
import {
  aiEvaluations,
  applications,
  candidates,
  customRoles,
  db,
  evaluationReviews,
  evaluationRubrics,
  interviewFeedbackRequests,
  interviewParticipants,
  interviews,
  member,
  organization,
  user,
  workspaceSettings,
} from "@harly/db";

import { getCandidateProfile } from "@/features/candidates/data";
import { hiddenScoreApplicationIds } from "@/features/evaluations/blind";
import { evaluateApplication } from "@/features/evaluations/evaluate";
import { submitReview, type ReviewInput } from "@/features/evaluations/reviews";
import { loadScoreFacts } from "@/features/evaluations/score-facts";
import { loadEvaluationDetails } from "@/features/evaluations/view";
import { getPipelineData } from "@/features/pipeline/data";
import { getRankingCounts, listRankedApplications } from "@/features/pipeline/ranking";
import { loadReviewCard } from "@/features/review-session/card";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { compareApplications, searchApplications } from "@/lib/mcp/tools/candidates/queries";
import {
  createEvaluationFixture,
  fakeModel,
  storedState,
  verdictAnswer,
} from "@/test-support/evaluation-fixture";

const integration =
  process.env.RUN_EVALUATION_PERSISTENCE_INTEGRATION === "1" ? describe : describe.skip;

const QUOTE = "Built Python services handling payments";
const criteria = [
  { key: "python", label: "Python", importance: "required", weight: 50 },
  { key: "kubernetes", label: "Kubernetes", weight: 25, description: "Runs clusters", isPrivate: true },
  { key: "postgres", label: "PostgreSQL", weight: 25 },
];
const answer = verdictAnswer({
  python: { status: "met", quote: QUOTE },
  postgres: { status: "not_met", quote: "Ran PostgreSQL migrations without downtime" },
});

integration("evaluation reviews", () => {
  const workspaces: string[] = [];
  const users: string[] = [];

  beforeEach(() => {
    fakeModel.reset();
    fakeModel.respond = answer;
  });
  afterAll(async () => {
    for (const id of workspaces) await db.delete(organization).where(eq(organization.id, id));
    for (const id of users) await db.delete(user).where(eq(user.id, id));
  });

  async function addMember(workspaceId: string, role: string) {
    const id = `reviewer-${randomUUID()}`;
    users.push(id);
    await db
      .insert(user)
      .values({ id, name: `User ${role}`, email: `${id}@example.test`, createdAt: new Date(), updatedAt: new Date() });
    await db
      .insert(member)
      .values({ id: `m-${id}`, organizationId: workspaceId, userId: id, role, createdAt: new Date() });
    return id;
  }

  function actAs(workspaceId: string, userId: string, roleKey: string) {
    Object.assign(session, { workspaceId, userId, roleKey });
  }

  async function setup() {
    const fixture = await createEvaluationFixture();
    workspaces.push(fixture.workspaceId);
    const rubricId = await fixture.publishRubric(criteria);
    const application = await fixture.addCandidate();
    const evaluate = () =>
      evaluateApplication({
        workspaceId: fixture.workspaceId,
        applicationId: application.applicationId,
        actor: null,
        trigger: "manual",
      });
    await evaluate();
    const recruiter = await addMember(fixture.workspaceId, "recruiter");
    actAs(fixture.workspaceId, recruiter, "recruiter");
    const row = async () =>
      (
        await db
          .select()
          .from(aiEvaluations)
          .where(eq(aiEvaluations.applicationId, application.applicationId))
      )[0]!;
    const review = async (input: Partial<ReviewInput> & { criterionKey: string }) =>
      submitReview({
        applicationId: application.applicationId,
        action: "override",
        toStatus: "met",
        note: "Checked in the portfolio.",
        expectedReviewId: null,
        expectedOutputHash: (await row()).outputHash,
        ...input,
      });
    return { ...fixture, ...application, rubricId, recruiter, evaluate, row, review };
  }

  it("follows a person merged, and stores nothing for one anonymized, while the model was answering", async () => {
    const s = await setup();
    const survivor = await s.addCandidate();
    // One application per person and job: the survivor takes over the duplicate's.
    await db.delete(applications).where(eq(applications.id, survivor.applicationId));
    const evaluate = () =>
      evaluateApplication({ workspaceId: s.workspaceId, applicationId: s.applicationId, actor: null, trigger: "manual" });

    fakeModel.meanwhile = () =>
      db.update(applications).set({ candidateId: survivor.candidateId }).where(eq(applications.id, s.applicationId));
    fakeModel.respond = verdictAnswer({ python: { status: "partial", quote: QUOTE } });
    await evaluate();
    const merged = await s.row();
    expect(merged.source).toBe("ai");
    // Left on the duplicate, erasing the person would not reach it.
    expect(merged.candidateId).toBe(survivor.candidateId);

    fakeModel.meanwhile = () =>
      db.update(candidates).set({ anonymizedAt: new Date() }).where(eq(candidates.id, survivor.candidateId));
    fakeModel.respond = answer;
    await expect(evaluate()).rejects.toThrow("can no longer be evaluated");
    expect((await s.row()).outputHash).toBe(merged.outputHash);
  });

  it("orders the suggestion by the score on screen, and never by a hidden one", async () => {
    const s = await setup();
    const other = await s.addCandidate();
    await evaluateApplication({
      workspaceId: s.workspaceId,
      applicationId: other.applicationId,
      actor: null,
      trigger: "manual",
    });
    // The other starts ahead on the automatic score alone.
    await db.update(aiEvaluations).set({ score: 80 }).where(eq(aiEvaluations.applicationId, other.applicationId));
    const list = async (userId: string, roleKey: string) => {
      actAs(s.workspaceId, userId, roleKey);
      const actor = await resolveSearchActor();
      const rows = await listRankedApplications(actor, s.jobId, { offset: 0, limit: 50 });
      return { rows, ids: rows.map((row) => row.id), counts: await getRankingCounts(actor, s.jobId) };
    };
    expect((await list(s.recruiter, "recruiter")).ids).toEqual([other.applicationId, s.applicationId]);

    await s.review({ criterionKey: "postgres" });
    const { reviewedScore } = await s.row();
    expect(reviewedScore).toBeGreaterThan(80);
    const reviewed = await list(s.recruiter, "recruiter");
    expect(reviewed.ids).toEqual([s.applicationId, other.applicationId]);
    expect(reviewed.rows[0]!.scoreFacts).toMatchObject({ reviewedScore, evidenceCoverage: 75 });

    // A panelist who still owes feedback on the leader.
    const panelist = await addMember(s.workspaceId, "hiring_manager");
    await db.update(workspaceSettings).set({ blindFeedbackStrict: true }).where(eq(workspaceSettings.organizationId, s.workspaceId));
    await db.insert(interviewFeedbackRequests).values({
      workspaceId: s.workspaceId,
      applicationId: s.applicationId,
      userId: panelist,
      dueAt: new Date(),
    });
    const blind = await list(panelist, "hiring_manager");
    expect(blind.ids).toEqual([other.applicationId, s.applicationId]);
    expect(blind.rows[1]).toMatchObject({
      evaluationHidden: true,
      needsEvaluation: false,
      aiScore: null,
      aiSummary: null,
      aiRecommendation: null,
      evidenceCoverage: null,
      scoreFacts: null,
    });
    expect(blind.counts).toEqual({ active: 2, unrated: 0 });
  });

  it("recomputes a reviewed score beside the original and records who and when", async () => {
    const s = await setup();
    const before = await s.row();
    expect(before).toMatchObject({ score: 67, evidenceCoverage: 75, reviewedScore: null, reviewedAt: null });

    await expect(s.review({ criterionKey: "kubernetes" })).resolves.toMatchObject({ ok: true });
    const after = await s.row();
    expect(after).toMatchObject({ score: 67, evidenceCoverage: 75, reviewedScore: 75, reviewedById: s.recruiter });
    expect(after.reviewedAt).toBeInstanceOf(Date);
    expect(after.updatedAt).toEqual(before.updatedAt);

    const facts = (await loadScoreFacts(s.workspaceId, [s.applicationId])).get(s.applicationId)!;
    expect(facts).toMatchObject({
      score: 67,
      evidenceCoverage: 75,
      evidenceCoverageBasis: "published_criteria_weight",
      reviewedScore: 75,
      reviewedEvidenceCoverage: 100,
      reviewedByName: "User recruiter",
    });

    // Nothing but ids leaves in the event, and the application is untouched.
    const { events } = await storedState(s.workspaceId, s.applicationId);
    expect(events.filter((event) => event.eventName === "evaluation.reviewed")).toEqual([
      {
        eventName: "evaluation.reviewed",
        payload: {
          application: { id: s.applicationId },
          candidate: { id: s.candidateId },
          job: { id: s.jobId },
          evaluation: { id: before.id },
          criterionKey: "kubernetes",
          action: "override",
        },
      },
    ]);
    const [application] = await db.select().from(applications).where(eq(applications.id, s.applicationId));
    expect(application).toMatchObject({ status: "active", currentStageId: s.stages.applied!.id });
  });

  it("keeps a history, requires a note for a change and lets a confirmation stand", async () => {
    const s = await setup();
    await expect(s.review({ criterionKey: "postgres", note: "  " })).resolves.toEqual({
      ok: false,
      reason: "note_required",
    });
    await expect(s.review({ criterionKey: "postgres", toStatus: "not_met" })).resolves.toEqual({
      ok: false,
      reason: "no_change",
    });
    const first = await s.review({ criterionKey: "postgres", action: "confirm", toStatus: undefined, note: null });
    expect(first.ok).toBe(true);
    const second = await s.review({
      criterionKey: "postgres",
      expectedReviewId: first.ok ? first.reviewId : null,
    });
    expect(second.ok).toBe(true);
    const rows = await db
      .select()
      .from(evaluationReviews)
      .where(eq(evaluationReviews.applicationId, s.applicationId))
      .orderBy(evaluationReviews.createdAt);
    expect(rows.map((row) => [row.action, row.fromStatus, row.toStatus])).toEqual([
      ["confirm", "not_met", "not_met"],
      ["override", "not_met", "met"],
    ]);
    expect((await s.row()).reviewedScore).toBe(100);
  });

  it("lets only one of two reviewers who saw the same state win, and ignores a repeat", async () => {
    const s = await setup();
    const results = await Promise.all([
      s.review({ criterionKey: "postgres", toStatus: "met" }),
      s.review({ criterionKey: "postgres", toStatus: "partial" }),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([{ ok: false, reason: "conflict" }]);

    const input = { criterionKey: "python", toStatus: "partial" as const, note: "Only scripts." };
    const once = await s.review(input);
    await expect(s.review(input)).resolves.toEqual(once);
    const rows = await db
      .select()
      .from(evaluationReviews)
      .where(eq(evaluationReviews.applicationId, s.applicationId));
    expect(rows).toHaveLength(2);
  });

  it("refuses a review of an evaluation that ran again in between", async () => {
    const s = await setup();
    const seen = (await s.row()).outputHash;
    fakeModel.respond = verdictAnswer({ python: { status: "met", quote: QUOTE } });
    await s.evaluate();
    await expect(
      s.review({ criterionKey: "postgres", expectedOutputHash: seen }),
    ).resolves.toEqual({ ok: false, reason: "conflict" });
  });

  it("survives a re-evaluation and is flagged when the version or criterion changed", async () => {
    const s = await setup();
    await s.review({ criterionKey: "kubernetes" });
    await s.review({ criterionKey: "python", toStatus: "partial" });
    await db.update(evaluationRubrics).set({ status: "archived" }).where(eq(evaluationRubrics.id, s.rubricId));
    await s.publishRubric(
      criteria.map((c) => (c.key === "kubernetes" ? { ...c, description: "Has designed clusters" } : c)),
      { version: 2 },
    );
    fakeModel.respond = verdictAnswer({ python: { status: "met", quote: QUOTE } });
    await s.evaluate();

    // python partial (50) and kubernetes met (25) by people, postgres unknown.
    expect(await s.row()).toMatchObject({ score: 100, reviewedScore: 67, reviewedById: s.recruiter });
    const detail = (await loadEvaluationDetails(s.workspaceId, [s.applicationId], { permissions: ["jobs:view"] })).get(s.applicationId)!;
    const byKey = new Map(detail.criteria.map((c) => [c.key, c]));
    expect(byKey.get("kubernetes")).toMatchObject({
      status: "met",
      machineStatus: "insufficient_evidence",
      stale: "criterion_changed",
      private: true,
    });
    expect(byKey.get("python")).toMatchObject({ status: "partial", machineStatus: "met", stale: "other_version" });
    expect(detail.version).toBe(2);
    expect(detail.runs.map((run) => run.version)).toEqual([2, 1]);
    expect(detail.runs[1]).toMatchObject({ score: 67, evidenceCoverage: 75, current: false });
  });

  it("keeps private criteria and reviewer notes from a member who cannot read the criteria", async () => {
    const s = await setup();
    await s.review({ criterionKey: "kubernetes" });
    const detail = (await loadEvaluationDetails(s.workspaceId, [s.applicationId], { permissions: ["candidates:view"] }))
      .get(s.applicationId)!;
    expect(detail).toMatchObject({ criteria: [], criteriaWithheld: true });
    expect(JSON.stringify(detail)).not.toMatch(/Kubernetes|portfolio/);
  });

  it("shows what the quote check stored, and tolerates its absence", async () => {
    const s = await setup();
    const view = async () =>
      (await loadEvaluationDetails(s.workspaceId, [s.applicationId], { permissions: ["jobs:view"] }))
        .get(s.applicationId)!.criteria.find((c) => c.key === "python")!.support;
    // What the quote check of the evaluation itself stored.
    await expect(view()).resolves.toMatchObject({ outcome: expect.any(String), quote: QUOTE });
    const row = await s.row();
    const stored = (support: unknown) =>
      db
        .update(aiEvaluations)
        .set({
          criteria: (row.criteria as Array<Record<string, unknown>>).map((c) =>
            c.key === "python" ? { ...c, support } : c,
          ),
        })
        .where(eq(aiEvaluations.id, row.id));
    await stored(undefined);
    await expect(view()).resolves.toBeNull();
    await stored({ outcome: "contradicted", reason: "negated", quote: QUOTE, passage: `No ${QUOTE}` });
    await expect(view()).resolves.toEqual({
      outcome: "contradicted",
      reason: "negated",
      quote: QUOTE,
      passage: `No ${QUOTE}`,
    });
  });

  it("has no reviews for criteria derived from the job", async () => {
    const s = await setup();
    await db.delete(evaluationRubrics).where(eq(evaluationRubrics.id, s.rubricId));
    await s.evaluate();
    await expect(s.review({ criterionKey: "python", toStatus: "partial" })).resolves.toEqual({
      ok: false,
      reason: "not_reviewable",
    });
  });

  it("refuses a role without collab:write, an unassigned reviewer and another workspace", async () => {
    const s = await setup();
    const other = await setup();
    await db.insert(customRoles).values([
      { workspaceId: s.workspaceId, key: "reader", name: "Reader", permissions: ["candidates:view"] },
      {
        workspaceId: s.workspaceId,
        key: "assigned",
        name: "Assigned",
        permissions: ["candidates:view", "collab:write"],
        scope: { jobAccess: "assigned" },
      },
    ]);
    const attempt = () =>
      submitReview({
        applicationId: s.applicationId,
        criterionKey: "python",
        action: "confirm",
        expectedReviewId: null,
        expectedOutputHash: null,
      });
    for (const role of ["reader", "assigned"]) {
      actAs(s.workspaceId, await addMember(s.workspaceId, role), role);
      await expect(attempt()).rejects.toThrow();
    }
    actAs(other.workspaceId, other.recruiter, "recruiter");
    await expect(attempt()).rejects.toThrow(/not found/i);
    expect((await loadScoreFacts(other.workspaceId, [s.applicationId])).size).toBe(0);
    expect((await loadEvaluationDetails(other.workspaceId, [s.applicationId], { permissions: ["jobs:view"] })).size).toBe(0);
    await expect(
      db.select().from(evaluationReviews).where(eq(evaluationReviews.applicationId, s.applicationId)),
    ).resolves.toEqual([]);
  });

  it("hides score and verdicts from a panelist who has not submitted, on every reader", async () => {
    const s = await setup();
    const panelist = await addMember(s.workspaceId, "interviewer");
    await db.insert(customRoles).values({
      workspaceId: s.workspaceId,
      key: "interviewer",
      name: "Interviewer",
      permissions: ["candidates:view", "jobs:view", "collab:write"],
      scope: { jobAccess: "all" },
    });
    const [interview] = await db
      .insert(interviews)
      .values({
        workspaceId: s.workspaceId,
        applicationId: s.applicationId,
        candidateId: s.candidateId,
        jobId: s.jobId,
        scheduledAt: new Date(Date.now() + 86_400_000),
      })
      .returning({ id: interviews.id });
    await db
      .insert(interviewParticipants)
      .values({ workspaceId: s.workspaceId, interviewId: interview!.id, userId: panelist });
    await s.review({ criterionKey: "kubernetes" });

    const readAll = async () => {
      const actor = await resolveSearchActor();
      const profile = (await getCandidateProfile(s.candidateId))!;
      const pipeline = await getPipelineData(s.jobId);
      const card = await loadReviewCard(actor, s.applicationId);
      const search = await searchApplications(actor, {
        minScore: 0,
        sort: "score",
        limit: 10,
        offset: 0,
      });
      const compare = await compareApplications(actor, [s.applicationId]);
      const board = pipeline.kind === "ready" ? pipeline.applications[0]! : null;
      return {
        profile: profile.aiEvaluations.length,
        hiddenOnProfile: profile.hiddenEvaluationApplicationIds,
        board: board && [board.aiScore, board.aiRecommendation, board.aiSummary, board.scoreFacts],
        card: card!.evaluation?.score ?? null,
        searchHits: search.total,
        compare: compare.rows.map((row) => [row.score, row.summary]),
      };
    };

    // Before the interview ends there is no feedback request yet.
    actAs(s.workspaceId, panelist, "interviewer");
    const hidden = {
      profile: 0,
      hiddenOnProfile: [s.applicationId],
      board: [null, null, null, null],
      card: null,
      searchHits: 0,
      compare: [[null, null]],
    };
    await expect(readAll()).resolves.toEqual(hidden);
    await expect(s.review({ criterionKey: "python", toStatus: "partial" })).resolves.toEqual({
      ok: false,
      reason: "hidden",
    });

    const [request] = await db
      .insert(interviewFeedbackRequests)
      .values({ workspaceId: s.workspaceId, interviewId: interview!.id, userId: panelist, dueAt: new Date() })
      .returning({ id: interviewFeedbackRequests.id });
    await expect(readAll()).resolves.toEqual(hidden);

    await db
      .update(interviewFeedbackRequests)
      .set({ status: "submitted" })
      .where(eq(interviewFeedbackRequests.id, request!.id));
    await expect(readAll()).resolves.toMatchObject({ profile: 1, card: 67, searchHits: 1, hiddenOnProfile: [] });
  });

  it("exempts decision makers unless review is strict, and nobody owes with blind feedback off", async () => {
    const s = await setup();
    await db.insert(interviewFeedbackRequests).values({
      workspaceId: s.workspaceId,
      applicationId: s.applicationId,
      userId: s.recruiter,
      dueAt: new Date(),
    });
    const hidden = async () =>
      (await hiddenScoreApplicationIds(await resolveSearchActor())).has(s.applicationId);
    const settings = (values: Partial<typeof workspaceSettings.$inferInsert>) =>
      db.update(workspaceSettings).set(values).where(eq(workspaceSettings.organizationId, s.workspaceId));
    await expect(hidden()).resolves.toBe(false);
    await settings({ blindFeedbackStrict: true });
    await expect(hidden()).resolves.toBe(true);
    await settings({ blindFeedbackEnabled: false });
    await expect(hidden()).resolves.toBe(false);
  });

  it("reads score facts in the same number of queries for one application or many", async () => {
    const s = await setup();
    const ids = [s.applicationId];
    for (let i = 0; i < 3; i++) {
      const next = await s.addCandidate();
      await evaluateApplication({
        workspaceId: s.workspaceId,
        applicationId: next.applicationId,
        actor: null,
        trigger: "manual",
      });
      ids.push(next.applicationId);
    }
    for (const id of ids) {
      const [evaluation] = await db.select().from(aiEvaluations).where(eq(aiEvaluations.applicationId, id));
      await submitReview({
        applicationId: id,
        criterionKey: "kubernetes",
        action: "override",
        toStatus: "met",
        note: "Checked.",
        expectedReviewId: null,
        expectedOutputHash: evaluation!.outputHash,
      });
    }
    let queries = 0;
    const counting = {
      select: ((...args: Parameters<typeof db.select>) => {
        queries++;
        return db.select(...args);
      }) as typeof db.select,
    };
    const count = async (wanted: string[]) => {
      queries = 0;
      expect((await loadScoreFacts(s.workspaceId, wanted, counting)).size).toBe(wanted.length);
      return queries;
    };
    const one = await count(ids.slice(0, 1));
    expect(await count(ids)).toBe(one);
    expect(one).toBe(3);
  });
});
