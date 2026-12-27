import "server-only";

import { and, eq, gte, sql } from "drizzle-orm";

import { aiUsageEvents, db, workspaceSettings } from "@harly/db";

import { normalizeTimeZone, trailingMonths, localMonthKey } from "@/features/reports/window";
import { getServerLogger } from "@/lib/logger";

import { AiLimitError } from "./limit-error";
import { ESTIMATED_PREFIX, RESERVED_PREFIX } from "./usage-surfaces";

/**
 * The monthly token limit. Before a call, its estimated tokens are written as a
 * usage row under one lock per workspace; after it, that row gets the real
 * numbers. A process that dies in between leaves the estimate counted. The lock
 * is released before the model is called.
 */

const log = getServerLogger().child({ component: "ai-budget" });

/** Share of the limit at which settings editors are told. */
export const WARNING_PERCENT = 80;

export type MonthlyBudget = { limit: number; used: number; left: number; monthKey: string };

type Reader = Pick<typeof db, "select">;

export async function monthlyBudget(
  workspaceId: string,
  database: Reader = db,
  now: Date = new Date(),
): Promise<MonthlyBudget | null> {
  const [settings] = await database
    .select({ limit: workspaceSettings.aiMonthlyTokenLimit, timeZone: workspaceSettings.timezone })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  if (!settings?.limit) return null;
  // The month turns at midnight in the workspace's time zone.
  const zone = normalizeTimeZone(settings.timeZone);
  const { window } = trailingMonths(1, zone, now);
  const [usage] = await database
    .select({
      used: sql<string>`coalesce(sum(${aiUsageEvents.promptTokens} + ${aiUsageEvents.completionTokens}), 0)`,
    })
    .from(aiUsageEvents)
    .where(and(eq(aiUsageEvents.workspaceId, workspaceId), gte(aiUsageEvents.createdAt, window.from)));
  const used = Number(usage?.used ?? 0);
  return {
    limit: settings.limit,
    used,
    left: Math.max(0, settings.limit - used),
    monthKey: localMonthKey(now, zone),
  };
}

export type ReservationInput = {
  workspaceId: string;
  surface: string;
  jobId?: string;
  userId?: string;
  provider: string;
  modelId: string;
  estimate: { promptTokens: number; completionTokens: number };
  /** A later call of work already let through: counted, never refused. */
  admitted?: boolean;
  now?: Date;
};

/**
 * Null when the workspace has no limit, and nothing is written. Throws
 * `AiLimitError` when the estimate does not fit in what is left of the month.
 */
export async function reserveAiTokens(input: ReservationInput): Promise<{ id: string } | null> {
  const [settings] = await db
    .select({ limit: workspaceSettings.aiMonthlyTokenLimit })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, input.workspaceId))
    .limit(1);
  if (!settings?.limit) return null;

  const tokens = input.estimate.promptTokens + input.estimate.completionTokens;
  const outcome = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`ai-budget:${input.workspaceId}`}, 0))`);
    // Read again under the lock: the limit may have changed or been removed.
    const budget = await monthlyBudget(input.workspaceId, tx, input.now);
    if (!budget) return null;
    if (!input.admitted && budget.used + tokens > budget.limit) return { budget, id: null };
    const [row] = await tx
      .insert(aiUsageEvents)
      .values({
        workspaceId: input.workspaceId,
        userId: input.userId ?? null,
        jobId: input.jobId ?? null,
        surface: `${RESERVED_PREFIX}${input.surface}`,
        provider: input.provider,
        modelId: input.modelId,
        ...input.estimate,
        ...(input.now ? { createdAt: input.now } : {}),
      })
      .returning({ id: aiUsageEvents.id });
    return { budget, id: row!.id };
  });
  if (!outcome) return null;

  const { budget, id } = outcome;
  const warnAt = (budget.limit * WARNING_PERCENT) / 100;
  if (id === null) {
    await warnSettingsEditors(input.workspaceId, "reached", budget);
    throw new AiLimitError();
  }
  if (budget.used < budget.limit && budget.used + tokens >= budget.limit) {
    await warnSettingsEditors(input.workspaceId, "reached", budget);
  } else if (budget.used < warnAt && budget.used + tokens >= warnAt) {
    await warnSettingsEditors(input.workspaceId, "warning", budget);
  }
  return { id };
}

/** Replace a reservation with what the call really used. */
export async function settleAiTokens(
  id: string,
  result: { surface: string; promptTokens: number; completionTokens: number; estimated: boolean },
): Promise<void> {
  await db
    .update(aiUsageEvents)
    .set({
      surface: result.estimated ? `${ESTIMATED_PREFIX}${result.surface}` : result.surface,
      promptTokens: result.promptTokens,
      completionTokens: result.completionTokens,
    })
    .where(eq(aiUsageEvents.id, id))
    // The reservation stays counted if this write fails.
    .catch((error) => log.warn({ error: String(error) }, "ai usage could not be reconciled"));
}

/** The provider refused the call, so nothing was spent. */
export async function releaseAiTokens(id: string): Promise<void> {
  await db
    .delete(aiUsageEvents)
    .where(eq(aiUsageEvents.id, id))
    .catch((error) => log.warn({ error: String(error) }, "ai reservation could not be released"));
}

/** Whether the month is already spent, for a message before any work starts. */
export async function aiLimitReached(workspaceId: string): Promise<boolean> {
  return (await monthlyBudget(workspaceId))?.left === 0;
}

/** Once per month, level and limit; a changed limit warns again. */
async function warnSettingsEditors(workspaceId: string, level: "warning" | "reached", budget: MonthlyBudget) {
  // Loaded on demand: every AI surface imports this module.
  const { notify } = await import("@/features/comms/notify");
  await notify({
    workspaceId,
    actorUserId: null,
    surface: "system",
    event: { kind: "team", type: "system" },
    notificationType: "ai_budget_threshold",
    href: "/settings/ai/usage",
    copy: {
      key: level === "warning" ? "aiLimitWarning" : "aiLimitReached",
      values: { percent: WARNING_PERCENT },
    },
    dedupeKey: `ai-budget:${budget.monthKey}:${level}:${budget.limit}`,
  }).catch((error) => log.warn({ error: String(error) }, "ai limit notice not delivered"));
}
