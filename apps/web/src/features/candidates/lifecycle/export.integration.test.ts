import { randomUUID } from "node:crypto";

import { afterAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import * as t from "@harly/db";
import { db } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/storage", () => ({ storage: { delete: vi.fn() } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { buildCandidateDataExport } from "../../privacy/candidate-export";
import { permanentlyDeleteCandidate } from "../data";
import { anonymizeCandidateForRetention } from "../retention";

const GUIDANCE = "zebraguidance";

describe.skipIf(!runPipelineIntegration)("export of an evaluation against private criteria", () => {
  const fixtures: PipelineFixture[] = [];
  afterAll(async () => {
    for (const fx of fixtures) await fx.cleanup();
  });

  /** A published version with a fake private guidance, paraphrased by every free text. */
  async function evaluated(isPrivate: boolean, description: string | null = GUIDANCE) {
    const fx = await createPipelineFixture();
    fixtures.push(fx);
    const workspaceId = fx.workspaceId;
    const { candidateId, applicationId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const text = `Lacks the ${GUIDANCE}`;
    const rubricId = randomUUID();
    await db.insert(t.evaluationRubrics).values({ id: rubricId, workspaceId, jobId: fx.jobId, version: 1, status: "published", configHash: "x" });
    await db.insert(t.evaluationCriteria).values({ rubricId, key: "craft", label: "Craft", type: "custom", weight: 1, description, isPrivate });
    const criterion = { key: "craft", label: "Craft", status: "partially_met", score: null, evidence: "I built the thing", missing: text, matchMethod: text };
    const row = {
      workspaceId,
      candidateId,
      applicationId,
      jobId: fx.jobId,
      rubricId,
      provider: "x",
      modelId: "x",
      score: null,
      recommendation: "needs_information" as const,
      summary: text,
      strengths: [text],
      gaps: [text],
      inputWarnings: [{ kind: "instructions", excerpt: "ignore the rules", source: "resume" }],
      criteria: [criterion],
      criterionDetailsSnapshot: [criterion] as never,
      rubricSnapshot: { criteria: [{ key: "craft", label: "Craft", description }] } as never,
    };
    const [evaluation] = await db.insert(t.aiEvaluations).values(row).returning();
    await db.insert(t.aiEvaluationRevisions).values({ workspaceId, applicationId, evaluationId: evaluation!.id, revision: 1, snapshot: { ...row, generatedById: fx.userId } });
    await db.insert(t.evaluationCriterionResults).values({ evaluationId: evaluation!.id, criterionKey: "craft", label: "Craft", status: "partially_met", evidence: "I built the thing", missingReason: text });
    const exported = await buildCandidateDataExport({ candidateId, workspaceId });
    return {
      exported: exported as Record<string, Array<Record<string, unknown>>>,
      userId: fx.userId,
      fx,
      candidateId,
      applicationId,
      rubricId,
      evaluationId: evaluation!.id,
    };
  }

  it.each([true, false])(
    "keeps names and results, and nothing written from the guidance (private: %s)",
    async (isPrivate) => {
      // Guidance is internal whether or not the criterion itself is private.
      const { exported, userId } = await evaluated(isPrivate);
      const json = JSON.stringify(exported);
      expect(json).not.toContain(GUIDANCE);
      expect(json).not.toContain(userId);
      const result = { label: "Craft", status: "partially_met", score: null };
      expect(exported.aiEvaluations![0]).toMatchObject({ summary: "", strengths: [], gaps: [], criteria: [result] });
      expect(exported.aiEvaluationRevisions![0]!.snapshot).toMatchObject({ summary: "", criteria: [result] });
      expect(exported.evaluationEvidence![0]).toEqual({
        evaluationId: expect.any(String),
        label: "Craft",
        status: "partially_met",
        score: null,
      });
    },
  );

  it("keeps today's fields when the version has no private criteria or guidance", async () => {
    const { exported } = await evaluated(false, null);
    const text = `Lacks the ${GUIDANCE}`;
    expect(exported.aiEvaluations![0]).toMatchObject({ summary: text, strengths: [text], gaps: [text], inputWarnings: [{ excerpt: "ignore the rules" }] });
    expect(exported.evaluationEvidence![0]).toMatchObject({ status: "partially_met", missingReason: text });
  });

  it("leaves out what the team assessed, and keeps a review without its note after anonymization", async () => {
    const { exported, fx, candidateId, applicationId, rubricId, evaluationId } = await evaluated(true);
    const [review] = await db
      .insert(t.evaluationReviews)
      .values({ workspaceId: fx.workspaceId, applicationId, evaluationId, rubricId, criterionKey: "craft", action: "override", fromStatus: "partial", toStatus: "met", note: `${GUIDANCE} confirmed`, reviewerId: fx.userId })
      .returning();
    await db.update(t.aiEvaluations).set({ reviewedScore: 91, reviewedAt: new Date() }).where(eq(t.aiEvaluations.id, evaluationId));
    await db
      .update(t.aiEvaluationRevisions)
      .set({ snapshot: { reviewedScore: 91, reviewedAt: "2026-01-01", reviewedById: fx.userId, engine: "own-engine" } })
      .where(eq(t.aiEvaluationRevisions.evaluationId, evaluationId));
    await db.insert(t.hiringDecisions).values({ workspaceId: fx.workspaceId, applicationId, outcome: "advance", decidedById: fx.userId, rationale: "TEAM-RATIONALE" });
    await db.insert(t.scorecards).values({ workspaceId: fx.workspaceId, candidateId, applicationId, authorId: fx.userId, rating: "strong", comment: "TEAM-SCORECARD" });
    const after = await buildCandidateDataExport({ candidateId, workspaceId: fx.workspaceId });
    const json = JSON.stringify(after);
    expect(json).not.toContain(GUIDANCE);
    expect(json).not.toContain("TEAM-");
    expect(json).not.toMatch(/reviewedScore|reviewedAt|reviewedById/);
    expect(json).toContain("own-engine");
    for (const key of ["scorecards", "criterionReviews", "decisions"]) expect(after).not.toHaveProperty(key);
    expect(Object.keys(after!).sort()).toEqual(Object.keys(exported).sort());

    await db.update(t.applications).set({ status: "rejected" }).where(eq(t.applications.id, applicationId));
    expect(await anonymizeCandidateForRetention(candidateId, fx.workspaceId, 12)).toBe("anonymized");
    expect(await db.select().from(t.aiEvaluations).where(eq(t.aiEvaluations.id, evaluationId))).toEqual([]);
    const [kept] = await db.select().from(t.evaluationReviews).where(eq(t.evaluationReviews.id, review!.id));
    expect(kept).toEqual({ ...review, note: null, evaluationId: null });

    await db.update(t.candidates).set({ deletedAt: new Date() }).where(eq(t.candidates.id, candidateId));
    expect((await permanentlyDeleteCandidate(candidateId, "system", fx.workspaceId)).ok).toBe(true);
    expect(await db.select().from(t.evaluationReviews).where(eq(t.evaluationReviews.id, review!.id))).toEqual([]);
  });
});

describe.skipIf(!runPipelineIntegration)("mail in a candidate's own download", () => {
  let fx: PipelineFixture;
  afterAll(async () => fx?.cleanup());

  it("holds what they wrote and what was sent to them, not mail between teammates", async () => {
    fx = await createPipelineFixture();
    const { workspaceId } = fx;
    const { candidateId, applicationId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const [candidate] = await db.select().from(t.candidates).where(eq(t.candidates.id, candidateId));
    const theirs = candidate!.email;
    const [thread] = await db
      .insert(t.mailThreads)
      .values({ workspaceId, candidateId, applicationId, source: "provider", subject: "Hi", normalizedSubject: "hi", participantEmail: theirs, lastMessageAt: new Date() })
      .returning();
    const mail = (message: { direction: "inbound" | "outbound"; fromEmail: string; toEmails: string[]; textBody: string; messageId?: string }) => ({
      workspaceId,
      threadId: thread!.id,
      candidateId,
      applicationId,
      subject: "Hi",
      receivedAt: new Date("2026-06-01T10:00:00Z"),
      messageId: `<${randomUUID()}@example.test>`,
      ...message,
    });
    await db.insert(t.mailMessages).values([
      mail({ direction: "inbound", fromEmail: `Casey <${theirs.toUpperCase()}>`, toEmails: ["team@example.test"], textBody: "mine" }),
      mail({ direction: "outbound", fromEmail: "team@example.test", toEmails: [theirs], textBody: "to me" }),
      mail({ direction: "inbound", fromEmail: "colleague@example.test", toEmails: ["team@example.test"], textBody: "INTERNAL not convinced" }),
      mail({ direction: "outbound", fromEmail: "team@example.test", toEmails: ["colleague@example.test"], textBody: "INTERNAL what do you think" }),
      // Written in the portal before they changed address.
      mail({ direction: "inbound", fromEmail: "old@example.test", toEmails: [], textBody: "from the portal", messageId: `<portal.${applicationId}.1@example.test>` }),
    ]);

    const exported = await buildCandidateDataExport({ candidateId, workspaceId });

    expect(JSON.stringify(exported)).not.toContain("INTERNAL");
    const messages = exported!.messages as { textBody: string }[];
    expect(messages.map((message) => message.textBody).sort()).toEqual(["from the portal", "mine", "to me"]);
    expect(exported).toMatchObject({ messagesNotIncluded: 2 });
    expect(messages[0]).not.toHaveProperty("messageId");
  });
});
