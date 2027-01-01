import { randomUUID } from "node:crypto";

import { and, asc, eq } from "drizzle-orm";
import { MockLanguageModelV4 } from "ai/test";
import { vi } from "vitest";

import {
  activityEvents,
  aiEvaluations,
  aiUsageEvents,
  applicationAnswers,
  applicationQuestions,
  applications,
  candidates,
  db,
  domainEventOutbox,
  evaluationCriteria,
  evaluationCriterionResults,
  evaluationRubrics,
  jobs,
  workspaceSettings,
} from "@harly/db";

import { claimDueEvaluationJobs } from "@/features/evaluations/service";

import { createPipelineFixture } from "./pipeline-fixture";

/** Synthetic resume used by the evaluation tests. */
export const RESUME_TEXT = [
  "Sam Sample",
  "Experience",
  "Backend Engineer, Acme Labs",
  "Jan 2019 - Dec 2023",
  "- Built Python services handling payments",
  "- Ran PostgreSQL migrations without downtime",
  "Skills",
  "Python, PostgreSQL",
  "Education",
  "Bachelor of Science in Computer Science, Example University",
].join("\n");

export type FakeFinding = "shows_met" | "shows_partly" | "shows_not_met" | "does_not_show";
export type FakeCheckItem = { id: string; criterion: string; quote: string };

/** Claims of the last verdict answer, by quote, for the default second check. */
const claimed = new Map<string, FakeFinding>();
const CONTROLS = /Commercial pilot licence|Welding|Accounting/;

/** Agrees with the first verdict, and sees through the control items. */
function agreeingJudge(item: FakeCheckItem): FakeFinding {
  return CONTROLS.test(item.criterion) ? "does_not_show" : (claimed.get(item.quote) ?? "shows_met");
}

export function checkItems(prompt: string): FakeCheckItem[] {
  return [...prompt.matchAll(/^id: (e\d+)\nCriterion: (.*)$[\s\S]*?^Quote: (.*)$/gm)].map((match) => ({
    id: match[1]!,
    criterion: match[2]!,
    quote: match[3]!,
  }));
}

/** What the fake provider answers; tests replace `respond` and `judge`. */
export const fakeModel = {
  prompts: [] as string[],
  respond: legacyAnswer as (prompt: string) => string,
  /** Awaited before each answer: what happens elsewhere while the model works. */
  meanwhile: null as (() => Promise<unknown>) | null,
  /** Prompts of the second check, kept apart from the evaluation prompts. */
  checks: [] as string[],
  judge: agreeingJudge as (item: FakeCheckItem) => FakeFinding,
  reset() {
    this.prompts = [];
    this.respond = legacyAnswer;
    this.meanwhile = null;
    this.checks = [];
    this.judge = agreeingJudge;
    claimed.clear();
  },
};

export function legacyAnswer(): string {
  return JSON.stringify({
    score: 91,
    recommendation: "strong_yes",
    summary: "The candidate has backend experience.",
    strengths: ["Python services"],
    gaps: ["No Kubernetes"],
    criteria: [
      { label: "Python", score: 90, evidence: "Built Python services handling payments" },
      { label: "Kubernetes", score: 10, evidence: null },
    ],
  });
}

export type FakeVerdict = {
  status: "met" | "partial" | "not_met" | "insufficient_evidence" | "not_applicable";
  quote?: string;
  source?: "resume" | "application_answer" | "profile";
};

/** The criterion keys listed in a verdict prompt, in order. */
export function promptKeys(prompt: string): string[] {
  return [...prompt.matchAll(/^- key: (\S+)$/gm)].map((match) => match[1]!);
}

/** Answers every criterion in the prompt; unlisted keys have no evidence. */
export function verdictAnswer(verdicts: Record<string, FakeVerdict>) {
  return (prompt: string): string => {
    const keys = promptKeys(prompt);
    if (keys.length === 0) return legacyAnswer();
    return JSON.stringify({
      verdicts: keys.map((key) => {
        const verdict = verdicts[key] ?? { status: "insufficient_evidence" };
        if (verdict.quote && verdict.status === "not_met") claimed.set(verdict.quote, "shows_not_met");
        return {
          key,
          status: verdict.status,
          quote: verdict.quote ?? null,
          source: verdict.source ?? null,
          confidence: "high",
          missing: verdict.quote ? null : "Nothing in the material covers this.",
        };
      }),
      summary: "The candidate has backend experience.",
      strengths: ["Python services"],
      gaps: [],
    });
  };
}

export function fakeLanguageModel() {
  return new MockLanguageModelV4({
    doGenerate: async (options) => {
      const prompt = options.prompt
        .flatMap((message) =>
          typeof message.content === "string"
            ? [message.content]
            : message.content.map((part) => (part.type === "text" ? part.text : "")),
        )
        .join("\n");
      await fakeModel.meanwhile?.();
      let text: string;
      if (prompt.includes("<<<ITEM ")) {
        fakeModel.checks.push(prompt);
        text = JSON.stringify({
          items: checkItems(prompt).map((item) => ({ id: item.id, finding: fakeModel.judge(item) })),
        });
      } else {
        fakeModel.prompts.push(prompt);
        text = fakeModel.respond(prompt);
      }
      return {
        content: [{ type: "text" as const, text }],
        finishReason: { unified: "stop" as const, raw: "stop" },
        usage: {
          inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 20, text: 20, reasoning: 0 },
        },
        warnings: [],
      };
    },
  });
}

export const FAKE_AI_CONFIG = {
  provider: "openai" as const,
  modelId: "fake-model",
  apiKey: "test-only",
  resumeAnonymization: false,
};

export async function createEvaluationFixture() {
  const base = await createPipelineFixture();
  await db.insert(workspaceSettings).values({ organizationId: base.workspaceId, aiAutoScore: true });
  await db
    .update(jobs)
    .set({
      title: "Backend Engineer",
      description: "Build backend services.",
      requirements: "3+ years Python required. Kubernetes is a plus.",
      experienceLevel: "Mid level",
      education: "Bachelor",
      keywords: ["Python", "Kubernetes"],
    })
    .where(eq(jobs.id, base.jobId));

  async function addCandidate(input: { answer?: string } = {}) {
    const stageId = base.stages.applied!.id;
    const { applicationId, candidateId } = await base.addApplication({ stageId });
    await db
      .update(candidates)
      .set({ firstName: "Sam", lastName: "Sample", headline: "Backend engineer", skills: ["Python"] })
      .where(eq(candidates.id, candidateId));
    await db
      .update(applications)
      .set({ appliedAt: new Date("2026-01-15T00:00:00.000Z") })
      .where(eq(applications.id, applicationId));
    if (input.answer) {
      const [question] = await db
        .insert(applicationQuestions)
        .values({
          workspaceId: base.workspaceId,
          jobId: base.jobId,
          key: `q-${randomUUID().slice(0, 8)}`,
          label: "Are you available weekends?",
          type: "short_text",
          order: 0,
        })
        .returning({ id: applicationQuestions.id });
      await db.insert(applicationAnswers).values({
        workspaceId: base.workspaceId,
        applicationId,
        questionId: question!.id,
        questionLabel: "Are you available weekends?",
        answer: input.answer,
      });
    }
    return { applicationId, candidateId };
  }

  async function publishRubric(
    criteria: Array<
      Partial<typeof evaluationCriteria.$inferInsert> & { key: string; label: string }
    >,
    options: { version?: number; jobId?: string; status?: string } = {},
  ) {
    const [rubric] = await db
      .insert(evaluationRubrics)
      .values({
        workspaceId: base.workspaceId,
        jobId: options.jobId ?? base.jobId,
        version: options.version ?? 1,
        status: options.status ?? "published",
        configHash: randomUUID(),
        publishedAt: new Date(),
      })
      .returning({ id: evaluationRubrics.id });
    await db.insert(evaluationCriteria).values(
      criteria.map((criterion, position) => ({
        type: "skill",
        importance: "preferred",
        weight: 50,
        position,
        ...criterion,
        rubricId: rubric!.id,
      })),
    );
    return rubric!.id;
  }

  return { ...base, addCandidate, publishRubric };
}

/** Everything an evaluation leaves behind, without ids and timestamps. */
export async function storedState(workspaceId: string, applicationId: string) {
  const [row] = await db
    .select()
    .from(aiEvaluations)
    .where(and(eq(aiEvaluations.workspaceId, workspaceId), eq(aiEvaluations.applicationId, applicationId)));
  const results = row
    ? await db
        .select()
        .from(evaluationCriterionResults)
        .where(eq(evaluationCriterionResults.evaluationId, row.id))
        .orderBy(asc(evaluationCriterionResults.criterionKey))
    : [];
  const rubrics = await db
    .select({
      status: evaluationRubrics.status,
      version: evaluationRubrics.version,
      id: evaluationRubrics.id,
    })
    .from(evaluationRubrics)
    .where(eq(evaluationRubrics.workspaceId, workspaceId))
    .orderBy(asc(evaluationRubrics.version));
  const activity = await db
    .select({ type: activityEvents.type, actorId: activityEvents.actorId, metadata: activityEvents.metadata })
    .from(activityEvents)
    .where(and(eq(activityEvents.workspaceId, workspaceId), eq(activityEvents.entityId, applicationId)));
  const events = (
    await db
      .select({ eventName: domainEventOutbox.eventName, payload: domainEventOutbox.payload })
      .from(domainEventOutbox)
      .where(eq(domainEventOutbox.workspaceId, workspaceId))
  ).filter(
    (event) => (event.payload as { application?: { id?: string } }).application?.id === applicationId,
  );
  return { row, results, rubrics, activity, events };
}

/**
 * What the queue of automatic evaluations would claim now, without claiming it:
 * other test files have jobs in the same database.
 */
export async function claimedByQueue() {
  const rolledBack = new Error("rolled back");
  let claimed: Awaited<ReturnType<typeof claimDueEvaluationJobs>> = [];
  await db
    .transaction(async (outer) => {
      const spy = vi
        .spyOn(db, "transaction")
        .mockImplementationOnce((work) => outer.transaction(work));
      claimed = await claimDueEvaluationJobs({ workerId: "queue-probe", limit: 500 });
      spy.mockRestore();
      throw rolledBack;
    })
    .catch((error) => {
      if (error !== rolledBack) throw error;
    });
  return claimed;
}

/** Usage rows are written without being awaited. */
export async function usageEvents(modelId: string, expected: number, workspaceId?: string) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const rows = await db.select().from(aiUsageEvents).where(eq(aiUsageEvents.modelId, modelId));
    const mine = workspaceId ? rows.filter((row) => row.workspaceId === workspaceId) : rows;
    if (mine.length >= expected) return mine;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return [];
}
