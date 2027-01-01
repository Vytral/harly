import "server-only";

import { db, aiUsageEvents } from "@harly/db";

import { getServerLogger } from "@/lib/logger";

const usageLogger = getServerLogger().child({ component: "ai-usage" });

export type AiUsageEvent = {
  surface: string;
  provider: string;
  modelId: string;
  workspaceId?: string;
  userId?: string;
  /** Hiring job the call was made for, when there is one. */
  jobId?: string;
  promptTokens: number;
  completionTokens: number;
};

// Process-global ring buffer for in-process recent-usage queries (diagnostics /
// a future live view) , the durable record lives in `ai_usage_events`.
const MAX_EVENTS = 500;

const store: { events: AiUsageEvent[] } =
  globalThis as unknown as { events: AiUsageEvent[] };
if (!store.events) store.events = [];

/**
 * Record token usage for one AI call. Never throws or rejects; awaiting it is
 * only needed by a caller that reads the usage back (a budget check).
 */
export function recordAiUsage(event: AiUsageEvent): Promise<void> {
  try {
    usageLogger.info(
      {
        surface: event.surface,
        provider: event.provider,
        modelId: event.modelId,
        workspaceId: event.workspaceId,
        userId: event.userId,
        jobId: event.jobId,
        promptTokens: event.promptTokens,
        completionTokens: event.completionTokens,
      },
      "ai usage",
    );
    store.events.push(event);
    if (store.events.length > MAX_EVENTS) {
      store.events.splice(0, store.events.length - MAX_EVENTS);
    }

    // Durable, per-call accounting (IA-04). Inserted best-effort so a DB hiccup
    // can never break the AI call.
    return db
      .insert(aiUsageEvents)
      .values({
        workspaceId: event.workspaceId ?? null,
        userId: event.userId ?? null,
        surface: event.surface,
        jobId: event.jobId ?? null,
        provider: event.provider,
        modelId: event.modelId,
        promptTokens: event.promptTokens,
        completionTokens: event.completionTokens,
      })
      .then(
        () => {},
        () => {},
      );
  } catch {
    // Observability must never break the AI call.
    return Promise.resolve();
  }
}

/** Most-recent-first list of recorded usage events (for diagnostics/UI). */
export function getRecentAiUsage(limit = MAX_EVENTS): AiUsageEvent[] {
  return store.events.slice(-limit).reverse();
}
