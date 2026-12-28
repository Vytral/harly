import "server-only";

import { randomUUID } from "node:crypto";

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";

import {
  db,
  candidates,
  slackDeliveries,
  slackDeliveryAttempts,
  workspaceSettings,
  type SlackDelivery,
} from "@harly/db";

import { isDemoMode } from "@harly/config";

import { sanitizeIntegrationError } from "@/features/integrations/health/model";
import { recordIntegrationFailure, recordIntegrationSuccess } from "@/features/integrations/health/repository";
import { createSlackClient, SLACK_REQUEST_TIMEOUT_MS } from "@/lib/slack/client";
import { getWorkspaceSlackConfig } from "@/lib/slack/config";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { createLogger } from "@/lib/logger";
import { recordSlackDelivery } from "@/server/observability/metrics";
import { inTurns } from "@/server/queue-turns";
import { withoutCandidateNames } from "@/server/notify/names";
import { eventTitle, type WebhookEvent } from "@/server/webhooks/events";
import { keepAlive } from "@harly/db/background";

const log = createLogger("slack-notifications");
const APP_URL = getHarlyPublicOrigin();
const MAX_ATTEMPTS = 6;
/**
 * How long one dispatch run may spend sending. The scheduler aborts the cron
 * request after 30 s (tooling/runtime/src/jobs.ts).
 */
const RUN_BUDGET_MS = 22_000;
/** Workspaces sent to at once; each one gets a single request at a time. */
const RUN_CONCURRENCY = 5;
const RETRY_BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000, 6 * 60 * 60_000, 24 * 60 * 60_000];

const EVENT_EMOJI: Partial<Record<WebhookEvent, string>> = {
  "application.created": "📥",
  "application.stage_changed": "↗️",
  "application.hired": "🎉",
  "application.rejected": "🚫",
  "candidate.created": "👤",
  "candidate.updated": "✏️",
  "candidate.referred": "🙌",
  "candidate.referral_deleted": "🗑️",
  "interview.scheduled": "📅",
  "interview.canceled": "❌",
  "interview.completed": "✅",
  "interview.rescheduled": "🔄",
  "task.completed": "✅",
  "job.published": "📣",
};

type SlackPayload = {
  text: string;
  blocks: Array<Record<string, unknown>>;
  /** Internal routing metadata; stripped before calling Slack. */
  _harly?: { candidateIds?: string[]; applicationIds?: string[] };
};

function sourceIds(data: Record<string, unknown>) {
  const candidate = data.candidate as Record<string, unknown> | undefined;
  const application = data.application as Record<string, unknown> | undefined;
  const candidateId =
    (candidate?.id as string) ??
    (application?.candidateId as string) ??
    (data.candidateId as string) ??
    null;
  const applicationId =
    (application?.id as string) ?? (data.applicationId as string) ?? null;

  return {
    candidateIds: candidateId ? [candidateId] : [],
    applicationIds: applicationId ? [applicationId] : [],
  };
}

function escapeSlackText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").slice(0, 240);
}

/** Build a deliberately minimal payload: names and job titles only, never contact data. */
export function buildSlackPayload(event: WebhookEvent, data: Record<string, unknown>): SlackPayload {
  const candidate = data.candidate as Record<string, unknown> | undefined;
  const application = data.application as Record<string, unknown> | undefined;
  const job = data.job as Record<string, unknown> | undefined;
  const rawWho = (candidate?.name as string) || (application?.candidateName as string) || null;
  const rawRole = (job?.title as string) || (application?.jobTitle as string) || null;
  const who = rawWho ? escapeSlackText(rawWho) : null;
  const role = rawRole ? escapeSlackText(rawRole) : null;
  const title = eventTitle(event);
  const detail = event === "job.published"
    ? role ? `“${role}” is now live` : null
    : who && role ? `${who} → ${role}` : who ?? role;
  const emoji = EVENT_EMOJI[event] ?? "🔔";
  const workflowMessage = typeof data.workflowMessage === "string" && data.workflowMessage.trim()
    ? escapeSlackText(data.workflowMessage.trim())
    : null;
  const text = `${detail ? `${title} , ${detail}` : title}${workflowMessage ? `: ${workflowMessage}` : ""}`;
  const mrkdwn = detail ? `${emoji} *${title}* , ${detail}` : `${emoji} *${title}*`;

  return {
    text,
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: mrkdwn } },
      ...(workflowMessage
        ? [{ type: "section", text: { type: "mrkdwn", text: workflowMessage } }]
        : []),
      { type: "context", elements: [{ type: "mrkdwn", text: `<${APP_URL}/dashboard|Open Harly>` }] },
    ],
  };
}

function slackErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object" || !("data" in error)) return null;
  const data = (error as { data?: { error?: unknown } }).data;
  return data && typeof data.error === "string" ? data.error : null;
}

function retryAfterMs(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  // The SDK's rate limit error carries `retryAfter` and no `data`.
  const sdkError = error as { retryAfter?: unknown; data?: { retry_after?: unknown; response_metadata?: { retry_after?: unknown; retryAfter?: unknown } } };
  const data = sdkError.data;
  const seconds = sdkError.retryAfter ?? data?.retry_after ?? data?.response_metadata?.retry_after ?? data?.response_metadata?.retryAfter;
  return typeof seconds === "number" && seconds > 0 ? seconds * 1000 : null;
}

const PERMANENT_ERRORS = new Set([
  "invalid_auth",
  "token_revoked",
  "account_inactive",
  "token_expired",
  "not_authed",
  "missing_scope",
  "channel_not_found",
  "not_in_channel",
  "is_archived",
  "no_permission",
]);
const AUTH_ERRORS = new Set([
  "invalid_auth",
  "token_revoked",
  "account_inactive",
  "token_expired",
  "not_authed",
]);

function nextRetryAt(attempt: number, error: unknown): Date | null {
  if (attempt >= MAX_ATTEMPTS) return null;
  // Never sooner than the backoff: a run of short Retry-After answers would
  // otherwise use up every attempt within minutes.
  const delay = Math.max(
    retryAfterMs(error) ?? 0,
    RETRY_BACKOFF_MS[attempt - 1] ?? RETRY_BACKOFF_MS.at(-1)!,
  );
  return new Date(Date.now() + delay);
}

function errorMessage(error: unknown): string {
  const code = slackErrorCode(error);
  if (code) return code;
  if (retryAfterMs(error)) return "ratelimited";
  return error instanceof Error ? sanitizeIntegrationError(error) : "Slack request failed";
}

/** Persist the notification before any best-effort send is attempted. */
export async function notifySlackEvent(
  workspaceId: string,
  event: WebhookEvent,
  data: Record<string, unknown>,
  options: { force?: boolean; database?: typeof db } = {},
): Promise<{ queued: boolean; skipped: boolean }> {
  try {
    const database = options.database ?? db;
    const config = await getWorkspaceSlackConfig(workspaceId, database);
    if (!config || (!options.force && !config.events.includes(event))) {
      return { queued: false, skipped: true };
    }

    const eventId = typeof data.eventId === "string" ? data.eventId : null;
    const payload: SlackPayload = {
      ...buildSlackPayload(event, await withoutCandidateNames(workspaceId, data, database)),
      _harly: sourceIds(data),
    };
    const [delivery] = await database
      .insert(slackDeliveries)
      .values({
        workspaceId,
        event,
        channelId: config.channelId,
        payload,
        dedupeKey: eventId,
        status: "pending",
      })
      .onConflictDoNothing({ target: [slackDeliveries.workspaceId, slackDeliveries.dedupeKey] })
      .returning({ id: slackDeliveries.id });

    if (delivery) {
      keepAlive(dispatchDueSlack(1, [delivery.id], database).catch((error) =>
        log.error({ workspaceId, deliveryId: delivery.id, error }, "Slack immediate dispatch failed"),
      ), "dispatchDueSlack");
    }
    // A deduplicated insert is already a durable success. This matters for a
    // retry that reaches the queue after the first worker committed the row.
    return { queued: Boolean(delivery) || Boolean(eventId), skipped: false };
  } catch (error) {
    log.error({ workspaceId, event, error }, "failed to enqueue Slack notification");
    throw error;
  }
}

function classify(error: unknown): "failed" | "dead_letter" {
  const code = slackErrorCode(error);
  return code && PERMANENT_ERRORS.has(code) ? "dead_letter" : "failed";
}

async function markSlackRevoked(workspaceId: string, database: typeof db = db): Promise<void> {
  await database.update(workspaceSettings).set({
    slackEnabled: false,
    slackBotTokenCiphertext: null,
    slackBotTokenIv: null,
    slackBotTokenTag: null,
    slackLastValidatedAt: null,
    slackRevokedAt: new Date(),
    updatedAt: new Date(),
  }).where(eq(workspaceSettings.organizationId, workspaceId));
}

export async function deliverSlack(
  delivery: SlackDelivery,
  workerId: string,
  database: typeof db = db,
  options: { requestTimeoutMs?: number; onRateLimit?: (retryAfterMs: number) => void } = {},
): Promise<"success" | "failed" | "dead_letter"> {
  // Public demo: never post to real Slack workspaces. Mark done so the queue
  // drains instead of retrying.
  if (isDemoMode()) {
    log.info({ deliveryId: delivery.id }, "[slack] Suppressed delivery (demo mode)");
    return "success";
  }

  const attempt = delivery.attempts + 1;
  const startedAt = new Date();
  let status: "success" | "failed" | "dead_letter" = "failed";
  const responseStatus: number | null = null;
  let slackError: string | null = null;
  let failure: unknown = null;
  // Set only once Slack itself was called, so local skips never count as a
  // failing connection.
  let providerCalled = false;

  try {
    const config = await getWorkspaceSlackConfig(delivery.workspaceId, database);
    if (!config) {
      slackError = "integration_disabled";
      status = "dead_letter";
    } else {
      const payload = delivery.payload as SlackPayload;
      const candidateIds = payload._harly?.candidateIds ?? [];
      if (candidateIds.length > 0) {
        const activeCandidates = await database
          .select({ id: candidates.id })
          .from(candidates)
          .where(
            and(
              eq(candidates.workspaceId, delivery.workspaceId),
              inArray(candidates.id, candidateIds),
              isNull(candidates.deletedAt),
            ),
          );
        if (activeCandidates.length !== new Set(candidateIds).size) {
          slackError = "candidate_deleted";
          status = "dead_letter";
        }
      }
      if (status === "dead_letter") {
        // Do not send a queued notification for a candidate that is no longer
        // active. The row remains as an auditable dead-letter outcome.
      } else {
        const message = { text: payload.text, blocks: payload.blocks };
        const client = createSlackClient(config.botToken, options.requestTimeoutMs);
        providerCalled = true;
        await client.chat.postMessage({
          channel: delivery.channelId,
          ...message,
        });
        status = "success";
      }
    }
  } catch (error) {
    failure = error;
    const wait = retryAfterMs(error);
    if (wait) options.onRateLimit?.(wait);
    slackError = errorMessage(error);
    status = classify(error);
    if (providerCalled) {
      await recordIntegrationFailure(delivery.workspaceId, "slack", error);
    }
    if (status === "dead_letter" && AUTH_ERRORS.has(slackErrorCode(error) ?? "")) {
      await markSlackRevoked(delivery.workspaceId, database).catch((revokeError) =>
        log.error({ workspaceId: delivery.workspaceId, error: revokeError }, "failed to mark Slack revoked"),
      );
    }
  }

  if (status === "failed" && attempt >= MAX_ATTEMPTS) status = "dead_letter";
  if (status === "success" && providerCalled) {
    await recordIntegrationSuccess(delivery.workspaceId, "slack", { startedAt });
  }
  await database.insert(slackDeliveryAttempts).values({
    workspaceId: delivery.workspaceId,
    deliveryId: delivery.id,
    attempt,
    status,
    responseStatus,
    slackError,
    error: failure && !slackError ? errorMessage(failure) : null,
    startedAt,
    finishedAt: new Date(),
  }).onConflictDoNothing().catch(() => undefined);

  await database.update(slackDeliveries).set({
    status,
    attempts: attempt,
    responseStatus,
    slackError,
    lastError: status === "success" ? null : slackError,
    nextRetryAt: status === "failed" ? nextRetryAt(attempt, failure) : null,
    deliveredAt: status === "success" ? new Date() : null,
    deadLetteredAt: status === "dead_letter" ? new Date() : null,
    lockedAt: null,
    lockedBy: null,
    updatedAt: new Date(),
  }).where(and(
    eq(slackDeliveries.id, delivery.id),
    eq(slackDeliveries.status, "processing"),
    eq(slackDeliveries.lockedBy, workerId),
  ));

  recordSlackDelivery(status);
  return status;
}

/**
 * Hand claims that were never attempted back to the queue, without counting an
 * attempt. With `retryAt` they are not due before it.
 */
async function releaseClaims(database: typeof db, ids: string[], workerId: string, retryAt?: Date) {
  if (ids.length === 0) return;
  await database
    .update(slackDeliveries)
    .set({
      status: "pending",
      ...(retryAt ? { nextRetryAt: retryAt } : {}),
      lockedAt: null,
      lockedBy: null,
      updatedAt: new Date(),
    })
    .where(and(
      inArray(slackDeliveries.id, ids),
      eq(slackDeliveries.lockedBy, workerId),
      eq(slackDeliveries.status, "processing"),
    ));
}

/**
 * Claim and deliver pending/retryable Slack rows, like `dispatchDueWebhooks`.
 *
 * Claims and sends take each workspace's oldest message first, then each one's
 * second, and so on. Workspaces are served concurrently, each one a request at a
 * time. A message that could not time out within the run's budget is not
 * started, and a rate-limited workspace's other messages wait out `Retry-After`;
 * both go back to the queue without counting an attempt.
 *
 * Delivery is at least once: Slack may have posted a message whose response did
 * not arrive in time, and the retry posts it again.
 */
export async function dispatchDueSlack(
  limit = 50,
  ids?: string[],
  database: typeof db = db,
  timings: {
    budgetMs?: number;
    requestTimeoutMs?: number;
    concurrency?: number;
  } = {},
) {
  const {
    budgetMs = RUN_BUDGET_MS,
    requestTimeoutMs = SLACK_REQUEST_TIMEOUT_MS,
    concurrency = RUN_CONCURRENCY,
  } = timings;
  const deadline = Date.now() + budgetMs;
  const workerId = randomUUID();
  const idsFilter = ids?.length
    ? sql`and delivery."id" in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`
    : sql``;
  const isDue = sql`(
    (delivery."status" in ('pending', 'failed') and (delivery."next_retry_at" is null or delivery."next_retry_at" <= now()))
    or (delivery."status" = 'processing' and delivery."locked_at" < now() - interval '5 minutes')
  )`;
  // `isDue` is checked again where the rows are locked: another worker may have
  // claimed one since it was ranked.
  const claimed = (await database.execute(sql`
    with ranked as (
      select delivery."id",
        row_number() over (partition by delivery."workspace_id" order by delivery."created_at") as turn
      from "slack_deliveries" as delivery
      where ${isDue}
      and not exists (
        select 1 from "slack_deliveries" as active
        where active."workspace_id" = delivery."workspace_id"
          and active."channel_id" = delivery."channel_id"
          and active."status" = 'processing'
          and active."id" <> delivery."id"
      )
      and not exists (
        select 1 from "slack_deliveries" as recent
        where recent."workspace_id" = delivery."workspace_id"
          and recent."channel_id" = delivery."channel_id"
          and recent."status" in ('success', 'failed')
          and recent."updated_at" > now() - interval '1 second'
      ) ${idsFilter}
    ),
    candidates as (
      select delivery."id"
      from "slack_deliveries" as delivery
      inner join ranked on ranked."id" = delivery."id"
      where ${isDue}
      order by ranked.turn, delivery."created_at"
      for update of delivery skip locked
      limit ${limit}
    )
    update "slack_deliveries" as delivery
    set "status" = 'processing', "locked_at" = now(), "locked_by" = ${workerId}, "updated_at" = now()
    from candidates
    where delivery."id" = candidates."id"
    returning delivery."id"
  `)) as unknown as Array<{ id: string }>;
  if (claimed.length === 0) return { processed: 0, success: 0, failed: 0, deadLetter: 0 };

  const rows = await database.select().from(slackDeliveries).where(and(
    inArray(slackDeliveries.id, claimed.map((row) => row.id)),
    eq(slackDeliveries.lockedBy, workerId),
    eq(slackDeliveries.status, "processing"),
  )).orderBy(asc(slackDeliveries.createdAt)).limit(limit);

  let processed = 0;
  let success = 0;
  let failed = 0;
  let deadLetter = 0;
  let firstError: unknown;
  const queue = inTurns(rows, (row) => row.workspaceId);
  const busy = new Set<string>();
  /** Rate-limited workspaces and when Slack accepts them again. */
  const limited = new Map<string, Date>();
  const inFlight = new Set<Promise<void>>();
  const canStart = () => Date.now() + requestTimeoutMs <= deadline;

  while (true) {
    while (inFlight.size < concurrency && canStart()) {
      const index = queue.findIndex((row) => !busy.has(row.workspaceId) && !limited.has(row.workspaceId));
      if (index < 0) break;
      const [row] = queue.splice(index, 1);
      if (!row) break;
      busy.add(row.workspaceId);
      processed += 1;
      const task: Promise<void> = deliverSlack(row, workerId, database, {
        requestTimeoutMs,
        onRateLimit: (waitMs) => limited.set(row.workspaceId, new Date(Date.now() + waitMs)),
      })
        .then(
          (result) => {
            if (result === "success") success += 1;
            else if (result === "dead_letter") deadLetter += 1;
            else failed += 1;
          },
          // The outcome could not be recorded: the lock expires and it is sent
          // again. Carry on with the rest and report the error afterwards.
          (error: unknown) => {
            failed += 1;
            firstError ??= error;
          },
        )
        .finally(() => {
          busy.delete(row.workspaceId);
          inFlight.delete(task);
        });
      inFlight.add(task);
    }
    if (inFlight.size === 0 || !canStart()) break;
    await Promise.race(inFlight);
  }

  await Promise.all(inFlight);
  for (const [workspaceId, retryAt] of limited) {
    const held = queue.filter((row) => row.workspaceId === workspaceId).map((row) => row.id);
    await releaseClaims(database, held, workerId, retryAt);
  }
  await releaseClaims(database, queue.filter((row) => !limited.has(row.workspaceId)).map((row) => row.id), workerId);
  if (firstError) throw firstError;

  return { processed, success, failed, deadLetter };
}

/** Keep delivery metadata bounded while retaining recent audit evidence. */
export async function purgeOldSlackDeliveries(): Promise<number> {
  const configuredDays = Number(process.env.SLACK_DELIVERY_RETENTION_DAYS ?? 90);
  const retentionDays = Number.isFinite(configuredDays)
    ? Math.max(30, Math.min(730, Math.floor(configuredDays)))
    : 90;
  const result = await db.execute(sql`
    delete from "slack_deliveries"
    where "created_at" < now() - make_interval(days => ${retentionDays})
      and "status" in ('success', 'dead_letter', 'failed')
  `);
  return Number((result as unknown as { count?: number }).count ?? 0);
}
