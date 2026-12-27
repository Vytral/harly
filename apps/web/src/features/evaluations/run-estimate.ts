import "server-only";

import { and, desc, eq, gte, inArray, sql, type SQL } from "drizzle-orm";

import { aiUsageEvents, db, evaluationCriteria, workspaceSettings, type Job } from "@harly/db";

import { aiEngineVersion, VERDICT_PROMPT_VERSION } from "@/features/evaluations/source-fields";
import type { WorkspaceAiConfig } from "@/lib/ai/config";
import {
  CRITERIA_PER_CALL,
  SUPPORT_CHECK_SURFACE,
  SUPPORT_ITEMS_PER_CALL,
  SUPPORT_MAX_ITEMS,
} from "@/lib/ai/surfaces/score-candidate";
import type { EvaluationMode } from "@/lib/evaluation/mode";
import { RULES_EVALUATION_VERSION } from "@/lib/evaluation/version";

import type { Range } from "./run-types";

export type RunScope = { includeClosed: boolean; onlyOutdated: boolean };

export function evaluationModeOf(job: Pick<Job, "evaluationMode">): EvaluationMode {
  return job.evaluationMode === "relaxed" || job.evaluationMode === "strict" ? job.evaluationMode : "balanced";
}

/** `applications a join candidates c` rows a run of this scope evaluates. */
export function runTargets(input: {
  workspaceId: string;
  job: Job;
  scope: RunScope;
  aiConfig: WorkspaceAiConfig | null;
  publishedId: string | null;
}): SQL {
  const { workspaceId, job, scope, aiConfig, publishedId } = input;
  const mode = evaluationModeOf(job);
  const current = aiConfig
    ? aiEngineVersion(aiConfig.modelId, mode, publishedId ? VERDICT_PROMPT_VERSION : undefined)
    : `${RULES_EVALUATION_VERSION}:${mode}`;
  const onVersion = publishedId ? sql` and e.rubric_id = ${publishedId}::uuid` : sql``;
  return sql`from applications a
    join candidates c on c.id = a.candidate_id and c.workspace_id = a.workspace_id
    where a.workspace_id = ${workspaceId} and a.job_id = ${job.id}::uuid
      and c.deleted_at is null and c.anonymized_at is null
      ${scope.includeClosed ? sql`` : sql`and a.status = 'active'`}
      ${
        scope.onlyOutdated
          ? sql`and not exists (select 1 from ai_evaluations e
              where e.workspace_id = a.workspace_id and e.application_id = a.id
                and e.source = ${aiConfig ? "ai" : "rules"} and e.engine_version = ${current}${onVersion})`
          : sql``
      }`;
}

export async function countRunTargets(where: SQL, database: Pick<typeof db, "execute"> = db): Promise<number> {
  const rows = (await database.execute(sql`select count(*)::int as n ${where}`)) as unknown as Array<{ n: number }>;
  return rows[0]!.n;
}

/** What one application costs: model calls, and tokens as a range. */
export type PerApplication = { calls: Range; tokens: Range; basis: "history" | "assumed" };

export async function estimatePerApplication(input: {
  workspaceId: string;
  job: Job;
  aiConfig: WorkspaceAiConfig | null;
  publishedId: string | null;
}): Promise<PerApplication> {
  const { workspaceId, job, aiConfig, publishedId } = input;
  if (!aiConfig) return { calls: { min: 0, max: 0 }, tokens: { min: 0, max: 0 }, basis: "assumed" };

  const criteria = publishedId
    ? await db
        .select({
          label: evaluationCriteria.label,
          description: evaluationCriteria.description,
          assessedIn: evaluationCriteria.assessedIn,
        })
        .from(evaluationCriteria)
        .where(eq(evaluationCriteria.rubricId, publishedId))
    : null;
  const asked = criteria?.filter((criterion) => criterion.assessedIn !== "interview");
  const verdictCalls = asked ? Math.ceil(asked.length / CRITERIA_PER_CALL) : 1;
  const checkCalls =
    asked && process.env.HARLY_AI_SUPPORT_CHECK !== "off"
      ? Math.ceil(Math.min(asked.length, SUPPORT_MAX_ITEMS) / SUPPORT_ITEMS_PER_CALL)
      : 0;
  const calls = { min: verdictCalls, max: verdictCalls + checkCalls };

  const recent = await db
    .select({
      surface: aiUsageEvents.surface,
      tokens: sql<number>`${aiUsageEvents.promptTokens} + ${aiUsageEvents.completionTokens}`,
    })
    .from(aiUsageEvents)
    .where(
      and(
        eq(aiUsageEvents.workspaceId, workspaceId),
        eq(aiUsageEvents.modelId, aiConfig.modelId),
        inArray(aiUsageEvents.surface, ["score", SUPPORT_CHECK_SURFACE]),
      ),
    )
    .orderBy(desc(aiUsageEvents.createdAt))
    .limit(100);
  const average = (surface: string) => {
    const rows = recent.filter((row) => row.surface === surface && Number(row.tokens) > 0);
    return rows.length ? rows.reduce((sum, row) => sum + Number(row.tokens), 0) / rows.length : null;
  };
  const scored = average("score");
  if (scored !== null) {
    const checked = average(SUPPORT_CHECK_SURFACE) ?? scored / 2;
    return {
      calls,
      tokens: {
        min: Math.round(verdictCalls * scored * 0.7),
        max: Math.round((verdictCalls * scored + checkCalls * checked) * 1.4),
      },
      basis: "history",
    };
  }
  // Four characters a token. Candidate material and answers are assumed.
  const text = [job.description, job.requirements, ...(asked ?? []).flatMap((c) => [c.label, c.description])];
  const jobTokens = Math.ceil(text.join("").length / 4);
  return {
    calls,
    tokens: {
      min: verdictCalls * (jobTokens + 1_500),
      max: verdictCalls * (jobTokens + 6_000) + checkCalls * 3_000,
    },
    basis: "assumed",
  };
}

export async function monthlyBudget(
  workspaceId: string,
  database: Pick<typeof db, "select"> = db,
): Promise<{ limit: number; used: number; left: number } | null> {
  const [settings] = await database
    .select({ limit: workspaceSettings.aiMonthlyTokenLimit })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  if (!settings?.limit) return null;
  const now = new Date();
  const [usage] = await database
    .select({
      used: sql<string>`coalesce(sum(${aiUsageEvents.promptTokens} + ${aiUsageEvents.completionTokens}), 0)`,
    })
    .from(aiUsageEvents)
    .where(
      and(
        eq(aiUsageEvents.workspaceId, workspaceId),
        gte(aiUsageEvents.createdAt, new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))),
      ),
    );
  const used = Number(usage!.used);
  return { limit: settings.limit, used, left: Math.max(0, settings.limit - used) };
}
