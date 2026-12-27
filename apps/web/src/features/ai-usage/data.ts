import "server-only";

import { and, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";

import { activityEvents, aiUsageEvents, db, jobs, workspaceSettings } from "@harly/db";

import { jobScopeSql } from "@/features/search/scope";
import { resolveActorAccess } from "@/features/workspaces/actor-access";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { addCalendarDays, normalizeTimeZone, trailingMonths, zonedMidnight } from "@/features/reports/window";
import { monthlyBudget, type MonthlyBudget } from "@/lib/ai/budget";
import { getCatalog } from "@/lib/ai/models-catalog";
import { getProvider } from "@/lib/ai/providers";
import { parseSurface } from "@/lib/ai/usage-surfaces";

export const USAGE_MONTHS = 12;
/** Jobs listed by name; the rest are added up. */
export const TOP_JOBS = 10;

export type TokenTotals = { tokens: number; calls: number };

export type ModelUsage = TokenTotals & {
  provider: string;
  modelId: string;
  /** Catalog list price in USD for these tokens; null when the model has none. */
  listPriceUsd: number | null;
};

export type AiUsageReport = {
  timeZone: string;
  /** `YYYY-MM`, oldest first. */
  months: Array<{ key: string; tokens: number }>;
  month: string;
  total: TokenTotals & {
    /** Part of `tokens` the provider never reported. */
    estimated: number;
    /** Part of `tokens` still held for calls that have not reported back. */
    reserved: number;
  };
  surfaces: Array<TokenTotals & { surface: string }>;
  models: ModelUsage[];
  /** Names only of jobs the viewer can open. */
  jobs: Array<TokenTotals & { id: string; title: string }>;
  otherJobs: TokenTotals;
  noJob: TokenTotals;
  evaluations: { ai: number; rules: number; rulesAtLimit: number };
  secondCheck: TokenTotals;
  budget: MonthlyBudget | null;
  limit: number | null;
  concurrency: number | null;
};

const tokenSum = sql<string>`coalesce(sum(${aiUsageEvents.promptTokens} + ${aiUsageEvents.completionTokens}), 0)`;

function monthBounds(key: string, zone: string) {
  const [year, month] = key.split("-").map(Number) as [number, number];
  const next = addCalendarDays({ year, month, day: 1 }, 32);
  return {
    from: zonedMidnight({ year, month, day: 1 }, zone),
    to: zonedMidnight({ ...next, day: 1 }, zone),
  };
}

export async function getAiUsageReport(input: { month?: string; now?: Date } = {}): Promise<AiUsageReport> {
  const { organization, user } = await requirePermission("settings:edit");
  const workspaceId = organization.id;
  const now = input.now ?? new Date();

  const [settings] = await db
    .select({
      timeZone: workspaceSettings.timezone,
      limit: workspaceSettings.aiMonthlyTokenLimit,
      concurrency: workspaceSettings.aiConcurrency,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  const timeZone = normalizeTimeZone(settings?.timeZone);
  const { keys, window } = trailingMonths(USAGE_MONTHS, timeZone, now);
  const month = input.month && keys.includes(input.month) ? input.month : keys[keys.length - 1]!;
  const bounds = monthBounds(month, timeZone);

  const inWorkspace = eq(aiUsageEvents.workspaceId, workspaceId);
  const inMonth = and(inWorkspace, gte(aiUsageEvents.createdAt, bounds.from), lt(aiUsageEvents.createdAt, bounds.to));

  // One index range scan each; the grouping sets cover the month in one pass.
  const [monthRows, grouped, activity, budget] = await Promise.all([
    db
      .select({
        key: sql<string>`to_char(${aiUsageEvents.createdAt} at time zone ${timeZone}::text, 'YYYY-MM')`,
        tokens: tokenSum,
      })
      .from(aiUsageEvents)
      .where(and(inWorkspace, gte(aiUsageEvents.createdAt, window.from)))
      .groupBy(sql`1`),
    db
      .select({
        set: sql<number>`grouping(${aiUsageEvents.surface}, ${aiUsageEvents.modelId}, ${aiUsageEvents.jobId})`,
        surface: aiUsageEvents.surface,
        provider: aiUsageEvents.provider,
        modelId: aiUsageEvents.modelId,
        jobId: aiUsageEvents.jobId,
        promptTokens: sql<string>`sum(${aiUsageEvents.promptTokens})`,
        completionTokens: sql<string>`sum(${aiUsageEvents.completionTokens})`,
        calls: sql<number>`count(*)::int`,
      })
      .from(aiUsageEvents)
      .where(inMonth)
      .groupBy(
        sql`grouping sets ((${aiUsageEvents.surface}), (${aiUsageEvents.provider}, ${aiUsageEvents.modelId}), (${aiUsageEvents.jobId}))`,
      ),
    db
      .select({
        type: activityEvents.type,
        atLimit: sql<boolean>`coalesce((${activityEvents.metadata} ->> 'aiLimit')::boolean, false)`,
        n: sql<number>`count(*)::int`,
      })
      .from(activityEvents)
      .where(
        and(
          eq(activityEvents.workspaceId, workspaceId),
          inArray(activityEvents.type, ["evaluation.ai_generated", "evaluation.rules_generated"]),
          gte(activityEvents.createdAt, bounds.from),
          lt(activityEvents.createdAt, bounds.to),
        ),
      )
      .groupBy(sql`1`, sql`2`),
    monthlyBudget(workspaceId, db, now),
  ]);

  const tokensOf = (row: (typeof grouped)[number]) => Number(row.promptTokens) + Number(row.completionTokens);
  const add = (into: TokenTotals, row: (typeof grouped)[number]) => {
    into.tokens += tokensOf(row);
    into.calls += row.calls;
  };

  const total = { tokens: 0, calls: 0, estimated: 0, reserved: 0 };
  const surfaces = new Map<string, TokenTotals>();
  const secondCheck = { tokens: 0, calls: 0 };
  // `grouping()` bits: surface, model, job; a 0 bit is a grouped column.
  for (const row of grouped.filter((r) => Number(r.set) === 0b011)) {
    const { surface, state } = parseSurface(row.surface!);
    add(total, row);
    if (state !== "reported") total[state] += tokensOf(row);
    const entry = surfaces.get(surface) ?? { tokens: 0, calls: 0 };
    add(entry, row);
    surfaces.set(surface, entry);
    if (surface.startsWith("score_support")) add(secondCheck, row);
  }

  const modelRows = grouped.filter((r) => Number(r.set) === 0b101);
  const prices = modelRows.length ? await listPrices(workspaceId) : () => null;
  const models = modelRows
    .map((row) => ({
      provider: row.provider!,
      modelId: row.modelId!,
      tokens: tokensOf(row),
      calls: row.calls,
      listPriceUsd: prices(row.provider!, row.modelId!, Number(row.promptTokens), Number(row.completionTokens)),
    }))
    .sort((a, b) => b.tokens - a.tokens);

  const jobRows = grouped.filter((r) => Number(r.set) === 0b110);
  const noJob = { tokens: 0, calls: 0 };
  jobRows.filter((r) => r.jobId === null).forEach((r) => add(noJob, r));
  const ranked = jobRows.filter((r) => r.jobId !== null).sort((a, b) => tokensOf(b) - tokensOf(a));
  const access = await resolveActorAccess(workspaceId, user.id);
  const visible = new Map(
    access && ranked.length
      ? (
          await db
            .select({ id: jobs.id, title: jobs.title })
            .from(jobs)
            .where(
              and(
                eq(jobs.workspaceId, workspaceId),
                inArray(jobs.id, ranked.map((r) => r.jobId!)),
                isNull(jobs.deletedAt),
                jobScopeSql(access),
              ),
            )
        ).map((job) => [job.id, job.title])
      : [],
  );
  const named: AiUsageReport["jobs"] = [];
  const otherJobs = { tokens: 0, calls: 0 };
  for (const row of ranked) {
    const title = visible.get(row.jobId!);
    if (title !== undefined && named.length < TOP_JOBS) {
      named.push({ id: row.jobId!, title, tokens: tokensOf(row), calls: row.calls });
    } else add(otherJobs, row);
  }

  const evaluations = { ai: 0, rules: 0, rulesAtLimit: 0 };
  for (const row of activity) {
    if (row.type === "evaluation.ai_generated") evaluations.ai += row.n;
    else {
      evaluations.rules += row.n;
      if (row.atLimit) evaluations.rulesAtLimit += row.n;
    }
  }

  const byMonth = new Map(monthRows.map((row) => [row.key, Number(row.tokens)]));
  return {
    timeZone,
    months: keys.map((key) => ({ key, tokens: byMonth.get(key) ?? 0 })),
    month,
    total,
    surfaces: [...surfaces]
      .map(([surface, totals]) => ({ surface, ...totals }))
      .sort((a, b) => b.tokens - a.tokens),
    models,
    jobs: named,
    otherJobs,
    noJob,
    evaluations,
    secondCheck,
    budget,
    limit: settings?.limit ?? null,
    concurrency: settings?.concurrency ?? null,
  };
}

/**
 * Only a hosted provider's catalog price is shown. Local models, a custom
 * endpoint and models the catalog does not price have none.
 */
async function listPrices(workspaceId: string) {
  const [settings] = await db
    .select({ provider: workspaceSettings.aiProvider, baseUrl: workspaceSettings.aiBaseUrl })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  const { providers } = await getCatalog();
  return (provider: string, modelId: string, promptTokens: number, completionTokens: number): number | null => {
    const info = getProvider(provider);
    if (!info?.catalogId || info.allowPrivateHosts) return null;
    if (settings?.baseUrl && settings.provider === provider) return null;
    const model = providers.find((p) => p.id === info.catalogId)?.models.find((m) => m.id === modelId);
    if (model?.inputCostPerM === undefined || model.outputCostPerM === undefined) return null;
    return (promptTokens * model.inputCostPerM + completionTokens * model.outputCostPerM) / 1_000_000;
  };
}
