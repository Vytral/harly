import "server-only";

import { randomUUID } from "node:crypto";

import { and, asc, eq, inArray, sql } from "drizzle-orm";

import { EVENT_HEADER, SIGNATURE_HEADER, signWebhookPayload } from "@harly/api";
import {
  db,
  webhookDeliveries,
  webhookDeliveryAttempts,
  webhookEndpoints,
  type WebhookDelivery,
  type WebhookEndpoint,
} from "@harly/db";
import { isDemoMode } from "@harly/config";

import { decryptSecret } from "@/lib/crypto";
import { safeFetchWebhook } from "@/lib/ssrf";
import { createLogger } from "@/lib/logger";

import { MAX_WEBHOOK_ATTEMPTS, RETRY_BACKOFF_MS } from "./events";

const demoLog = createLogger("webhooks");

const REQUEST_TIMEOUT_MS = 10_000;
/**
 * How long one dispatch run may spend delivering. The scheduler aborts the cron
 * request after 30 s (tooling/runtime/src/jobs.ts), and the route has other work.
 */
const RUN_BUDGET_MS = 22_000;
/** Endpoints delivered to at once; each one gets a single request at a time. */
const RUN_CONCURRENCY = 5;
const RESPONSE_BODY_LIMIT = 500;

/** Also bounds the steps the signal cannot abort, such as resolving the host. */
function rejectOnAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

function envelopeRecord(payload: unknown): Record<string, unknown> {
  return payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {};
}

function nextRetryAt(attempts: number): Date | null {
  // `attempts` already includes the failed attempt. The first failure must
  // therefore use the first configured delay (one minute), not the second.
  const delay = RETRY_BACKOFF_MS[attempts - 1];
  return delay ? new Date(Date.now() + delay) : null;
}

/**
 * Deliver a single queued webhook to its endpoint and record the outcome.
 * Used both for the immediate best-effort send (emit) and for retries (cron).
 */
export async function deliverWebhook(
  delivery: WebhookDelivery,
  endpoint: WebhookEndpoint,
  options?: { workerId?: string; timeoutMs?: number },
): Promise<"success" | "failed" | "exhausted"> {
  // Public demo: never make real outbound webhook requests to arbitrary URLs.
  // Treat the delivery as terminally done so the queue drains instead of
  // retrying forever.
  if (isDemoMode()) {
    demoLog.info(
      { deliveryId: delivery.id, event: delivery.event },
      "[webhooks] Suppressed delivery (demo mode)",
    );
    return "success";
  }

  const attemptNumber = delivery.attempts + 1;
  const startedAt = new Date();
  const body = JSON.stringify(delivery.payload);
  const timestamp = Math.floor(Date.now() / 1000);

  let responseStatus: number | null = null;
  let responseBody: string | null = null;
  let ok = false;

  try {
    const secret = decryptSecret({
      ciphertext: endpoint.secretCiphertext,
      iv: endpoint.secretIv,
      tag: endpoint.secretTag,
    });

    const signal = AbortSignal.timeout(options?.timeoutMs ?? REQUEST_TIMEOUT_MS);
    const response = await rejectOnAbort(safeFetchWebhook(endpoint.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Harly-Webhooks/1.0",
        [EVENT_HEADER]: delivery.event,
        "X-Harly-Event-Id": typeof envelopeRecord(delivery.payload).eventId === "string" ? String(envelopeRecord(delivery.payload).eventId) : "",
        "X-Harly-Event-Version": String(envelopeRecord(delivery.payload).eventVersion ?? 1),
        "X-Harly-Schema-Version": String(envelopeRecord(delivery.payload).schemaVersion ?? 1),
        "X-Harly-Workspace": delivery.workspaceId,
        [SIGNATURE_HEADER]: signWebhookPayload({ secret, body, timestamp }),
        "X-Harly-Delivery": delivery.id,
      },
      body,
      signal,
    }), signal);

    responseStatus = response.status;
    // PostgreSQL text cannot hold a NUL. Left in, the outcome would never be
    // saved and the delivery would be sent again without end.
    responseBody = (await response.text().catch(() => ""))
      .replaceAll("\0", "")
      .slice(0, RESPONSE_BODY_LIMIT);
    ok = response.ok;
  } catch (error) {
    responseBody = (error instanceof Error ? error.message : "Request failed").slice(
      0,
      RESPONSE_BODY_LIMIT,
    );
  }

  const status: "success" | "failed" | "exhausted" = ok
    ? "success"
    : attemptNumber >= MAX_WEBHOOK_ATTEMPTS
      ? "exhausted"
      : "failed";

  const error = !ok && responseStatus === null ? responseBody : null;

  // Attempt rows are immutable operational history. Failure to write the
  // secondary audit record must never strand the delivery itself.
  await db
    .insert(webhookDeliveryAttempts)
    .values({
      workspaceId: delivery.workspaceId,
      deliveryId: delivery.id,
      attempt: attemptNumber,
      status: ok ? "success" : status === "exhausted" ? "dead_letter" : "failed",
      responseStatus,
      responseBody: responseStatus === null ? null : responseBody,
      error,
      startedAt,
      finishedAt: new Date(),
    })
    .onConflictDoNothing()
    .catch(() => undefined);

  await db
    .update(webhookDeliveries)
    .set({
      status,
      attempts: attemptNumber,
      responseStatus,
      responseBody,
      lastError: error,
      deliveredAt: ok ? new Date() : null,
      nextRetryAt: status === "failed" ? nextRetryAt(attemptNumber) : null,
      deadLetteredAt: status === "exhausted" ? new Date() : null,
      lockedAt: null,
      lockedBy: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(webhookDeliveries.id, delivery.id),
        options?.workerId
          ? eq(webhookDeliveries.lockedBy, options.workerId)
          : undefined,
        options?.workerId
          ? eq(webhookDeliveries.status, "processing")
          : undefined,
      ),
    );

  return status;
}

/** Each endpoint's oldest delivery, then each one's second, and so on. */
function inTurns<T extends { endpoint: { id: string } }>(oldestFirst: readonly T[]): T[] {
  const taken = new Map<string, number>();
  return oldestFirst
    .map((row) => {
      const turn = taken.get(row.endpoint.id) ?? 0;
      taken.set(row.endpoint.id, turn + 1);
      return { row, turn };
    })
    .sort((a, b) => a.turn - b.turn)
    .map(({ row }) => row);
}

/** Hand claims that were never attempted back to the queue. */
async function releaseClaims(ids: string[], workerId: string) {
  if (ids.length === 0) return;
  await db
    .update(webhookDeliveries)
    .set({
      status: "pending",
      lockedAt: null,
      lockedBy: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        inArray(webhookDeliveries.id, ids),
        eq(webhookDeliveries.lockedBy, workerId),
        eq(webhookDeliveries.status, "processing"),
      ),
    );
}

/**
 * Pick due deliveries (pending or failed-and-ready) and attempt them. Invoked
 * by the cron route. Returns a small summary for observability.
 *
 * Claims and sends take each endpoint's oldest delivery first, then each one's
 * second, and so on, so older backlogs cannot use up the batch or the budget. Endpoints are served
 * concurrently, each one oldest first and one request at a time. A delivery
 * that could not time out within the run's budget is not started; it goes back
 * to the queue without counting an attempt.
 */
export async function dispatchDueWebhooks(
  limit = 50,
  ids?: string[],
  timings: {
    budgetMs?: number;
    requestTimeoutMs?: number;
    concurrency?: number;
  } = {},
): Promise<{ processed: number; success: number; failed: number }> {
  const {
    budgetMs = RUN_BUDGET_MS,
    requestTimeoutMs = REQUEST_TIMEOUT_MS,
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
  const claimed = (await db.execute(sql`
    with ranked as (
      select delivery."id",
        row_number() over (partition by delivery."endpoint_id" order by delivery."created_at") as turn
      from "webhook_deliveries" as delivery
      inner join "webhook_endpoints" as endpoint
        on endpoint."id" = delivery."endpoint_id"
        and endpoint."enabled" = true
      where ${isDue}
      ${idsFilter}
    ),
    candidates as (
      select delivery."id"
      from "webhook_deliveries" as delivery
      inner join ranked on ranked."id" = delivery."id"
      where ${isDue}
      order by ranked.turn, delivery."created_at"
      for update of delivery skip locked
      limit ${limit}
    )
    update "webhook_deliveries" as delivery
    set "status" = 'processing', "locked_at" = now(), "locked_by" = ${workerId}, "updated_at" = now()
    from candidates
    where delivery."id" = candidates."id"
    returning delivery."id"
  `)) as unknown as Array<{ id: string }>;

  if (claimed.length === 0) return { processed: 0, success: 0, failed: 0 };

  const due = await db
    .select({ delivery: webhookDeliveries, endpoint: webhookEndpoints })
    .from(webhookDeliveries)
    .innerJoin(
      webhookEndpoints,
      eq(webhookEndpoints.id, webhookDeliveries.endpointId),
    )
    .where(
      and(
        inArray(webhookDeliveries.id, claimed.map((row) => row.id)),
        eq(webhookDeliveries.lockedBy, workerId),
        eq(webhookEndpoints.enabled, true),
      ),
    )
    .orderBy(asc(webhookDeliveries.createdAt))
    .limit(limit);

  // Endpoint can be disabled after the claim and before the read above. Put
  // those rows back in the queue rather than stranding them as `processing`.
  const dueIds = new Set(due.map((row) => row.delivery.id));
  await releaseClaims(
    claimed.map((row) => row.id).filter((id) => !dueIds.has(id)),
    workerId,
  );

  let processed = 0;
  let success = 0;
  let failed = 0;
  let firstError: unknown;
  const queue = inTurns(due);
  const busy = new Set<string>();
  const inFlight = new Set<Promise<void>>();
  const canStart = () => Date.now() + requestTimeoutMs <= deadline;

  while (true) {
    while (inFlight.size < concurrency && canStart()) {
      const index = queue.findIndex((row) => !busy.has(row.endpoint.id));
      if (index < 0) break;
      const [row] = queue.splice(index, 1);
      if (!row) break;
      busy.add(row.endpoint.id);
      processed += 1;
      const task: Promise<void> = deliverWebhook(row.delivery, row.endpoint, {
        workerId,
        timeoutMs: requestTimeoutMs,
      })
        .then(
          (result) => {
            if (result === "success") success += 1;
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
          busy.delete(row.endpoint.id);
          inFlight.delete(task);
        });
      inFlight.add(task);
    }
    if (inFlight.size === 0 || !canStart()) break;
    await Promise.race(inFlight);
  }

  await releaseClaims(queue.map((row) => row.delivery.id), workerId);
  await Promise.all(inFlight);
  if (firstError) throw firstError;

  return { processed, success, failed };
}
