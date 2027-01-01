import "server-only";

import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";

import { ApiError } from "@harly/api";
import {
  db,
  webhookDeliveries,
  type WebhookDelivery,
  type WebhookEndpoint,
} from "@harly/db";

import { createLogger } from "@/lib/logger";
import { enforcePersistentRateLimit } from "@/server/api/ratelimit";
import { dispatchDueWebhooks } from "@/server/webhooks/dispatch";
import { endpointWants, jobOfEvent, type FilterDatabase } from "@/server/webhooks/filters";
import { namesAnErasedPerson } from "@/server/webhooks/subjects";

import {
  assertDeveloperAccess,
  getWebhookEndpoint,
  type DeveloperCaller,
  type WebhookDeliveryStatus,
} from "./data";
import { WebhookRefusal } from "./webhook-refusal";
import { keepAlive } from "@harly/db/background";

const log = createLogger("developers");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `created_at` to the microsecond, then the id: a stable place in the log. */
const CURSOR = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?\+\d\d(?::\d\d)?)\|([0-9a-f-]{36})$/i;

export const BULK_REPLAY_LIMIT = 500;
/** Bulk replays of one endpoint, and single ones. */
export const BULK_REPLAY_RATE = { limit: 6, windowMs: 10 * 60_000 } as const;
export const SINGLE_REPLAY_RATE = { limit: 60, windowMs: 60_000 } as const;

function encodeCursor(at: string, id: string) {
  return Buffer.from(`${at}|${id}`).toString("base64url");
}

function decodeCursor(cursor: string) {
  const match = CURSOR.exec(Buffer.from(cursor, "base64url").toString("utf8"));
  if (!match || !UUID.test(match[2]!)) throw ApiError.badRequest("Invalid cursor.");
  return { at: match[1]!, id: match[2]! };
}

/**
 * A record, event or delivery id; an HTTP status; or else text from the error or
 * the receiver's answer.
 */
function searchClause(search: string): SQL {
  if (UUID.test(search)) {
    const id = search.toLowerCase();
    return sql`(${webhookDeliveries.id} = ${id}::uuid
      or ${webhookDeliveries.payload}->>'eventId' = ${id}
      or ${webhookDeliveries.payload}->'aggregate'->>'id' = ${id})`;
  }
  if (/^[1-5]\d\d$/.test(search)) {
    return sql`${webhookDeliveries.responseStatus} = ${Number(search)}`;
  }
  const like = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
  return sql`(${webhookDeliveries.lastError} ilike ${like} or ${webhookDeliveries.responseBody} ilike ${like})`;
}

/** A page of one endpoint's log, newest first. Never returns a body. */
export async function searchWebhookDeliveries(input: {
  workspaceId: string;
  endpointId: string;
  status?: WebhookDeliveryStatus;
  event?: string;
  search?: string;
  cursor?: string;
  limit?: number;
  caller?: DeveloperCaller;
}): Promise<{ rows: WebhookDelivery[]; nextCursor: string | null }> {
  await assertDeveloperAccess(input.workspaceId, "webhooks:read", input.caller);
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
  const after = input.cursor ? decodeCursor(input.cursor) : null;
  const search = input.search?.trim().slice(0, 200);
  const found = await db
    .select({ delivery: webhookDeliveries, at: sql<string>`${webhookDeliveries.createdAt}::text` })
    .from(webhookDeliveries)
    .where(
      and(
        eq(webhookDeliveries.workspaceId, input.workspaceId),
        eq(webhookDeliveries.endpointId, input.endpointId),
        input.status ? eq(webhookDeliveries.status, input.status) : undefined,
        input.event ? eq(webhookDeliveries.event, input.event) : undefined,
        search ? searchClause(search) : undefined,
        after
          ? sql`(${webhookDeliveries.createdAt}, ${webhookDeliveries.id}) < (${after.at}::timestamptz, ${after.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(webhookDeliveries.createdAt), desc(webhookDeliveries.id))
    .limit(limit + 1);
  const page = found.slice(0, limit);
  const last = page.at(-1);
  return {
    rows: page.map((row) => row.delivery),
    nextCursor: found.length > limit && last ? encodeCursor(last.at, last.delivery.id) : null,
  };
}

/** Deliveries waiting on a paused endpoint, counted no further than `cap`. */
export async function countWaitingDeliveries(workspaceId: string, endpointId: string, cap = 10_000) {
  const [row] = (await db.execute(sql`
    select count(*)::int as count from (
      select 1 from webhook_deliveries
      where workspace_id = ${workspaceId} and endpoint_id = ${endpointId}
        and status in ('pending', 'failed')
      limit ${cap}
    ) as waiting
  `)) as unknown as Array<{ count: number }>;
  return row?.count ?? 0;
}

const envelopeOf = (payload: unknown) =>
  (payload && typeof payload === "object" ? payload : {}) as {
    data?: Record<string, unknown>;
    purged?: boolean;
  };

/** Why a delivery may not be sent to this endpoint again, or null. */
async function replayRefusal(
  database: FilterDatabase,
  endpoint: WebhookEndpoint,
  original: WebhookDelivery,
) {
  const envelope = envelopeOf(original.payload);
  if (envelope.purged) return "bodyRemoved" as const;
  const job = jobOfEvent(database, endpoint.workspaceId, original.event, envelope.data ?? {});
  if (!(await endpointWants(endpoint, original.event, job))) {
    // The test ping of the REST API borrows an event name the endpoint may not have.
    if ((envelope.data as { test?: unknown } | undefined)?.test !== true) return "notSubscribed" as const;
  }
  if (await namesAnErasedPerson(database, endpoint.workspaceId, original.payload)) {
    return "subjectErased" as const;
  }
  return null;
}

const REFUSALS = {
  bodyRemoved: "The body of this delivery is no longer kept.",
  notSubscribed: "This endpoint no longer asks for this event.",
  subjectErased: "The person this delivery is about has been erased.",
} as const;

/**
 * Queue a delivery again, with the same event id. While a replay of it is still
 * on its way, that one is returned instead of adding another.
 */
export async function replayWebhookDelivery(input: {
  workspaceId: string;
  endpointId: string;
  deliveryId: string;
  caller?: DeveloperCaller;
}): Promise<WebhookDelivery> {
  await assertDeveloperAccess(input.workspaceId, "webhooks:write", input.caller);
  const endpoint = await getWebhookEndpoint({
    workspaceId: input.workspaceId,
    id: input.endpointId,
  });
  await enforcePersistentRateLimit(`webhook-replay:${endpoint.id}`, SINGLE_REPLAY_RATE);

  const { replay, queued } = await db.transaction(async (tx) => {
    const [original] = await tx
      .select()
      .from(webhookDeliveries)
      .where(
        and(
          eq(webhookDeliveries.id, input.deliveryId),
          eq(webhookDeliveries.workspaceId, input.workspaceId),
          eq(webhookDeliveries.endpointId, input.endpointId),
        ),
      )
      .limit(1);
    if (!original) throw ApiError.notFound("Webhook delivery not found.");
    const rootId = original.replayOfId ?? original.id;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`webhook-replay:${rootId}`}, 0))`);

    const refusal = await replayRefusal(tx, endpoint, original);
    if (refusal) throw new WebhookRefusal(refusal, ApiError.conflict(REFUSALS[refusal]));

    const [open] = await tx
      .select()
      .from(webhookDeliveries)
      .where(
        and(
          eq(webhookDeliveries.endpointId, endpoint.id),
          eq(webhookDeliveries.replayOfId, rootId),
          inArray(webhookDeliveries.status, ["pending", "processing", "failed"]),
        ),
      )
      .limit(1);
    if (open) return { replay: open, queued: false };

    const [row] = await tx
      .insert(webhookDeliveries)
      .values({
        workspaceId: input.workspaceId,
        endpointId: input.endpointId,
        event: original.event,
        payload: original.payload,
        status: "pending",
        attempts: 0,
        replayOfId: rootId,
      })
      .returning();
    return { replay: row!, queued: true };
  });

  // Sent now rather than at the next scheduled run, which is the safety net. A
  // paused endpoint keeps it queued.
  if (queued) {
    keepAlive(dispatchDueWebhooks(1, [replay.id]).catch((err) =>
      log.error({ err, deliveryId: replay.id }, "replayWebhookDelivery: immediate dispatch failed"),
    ), "dispatchDueWebhooks");
  }
  return replay;
}

export type BulkReplayStatus = "failed" | "dead_letter";

/** How many candidates one call examines, whatever it ends up queueing. */
const SCAN_LIMIT = 4 * BULK_REPLAY_LIMIT;

/**
 * Queue again what failed since a moment, oldest first, at most `limit` at a
 * time. A delivery with a replay that was not itself given up is left alone, so
 * pressing twice adds nothing. A delivery still being retried stops retrying:
 * its replay takes over.
 */
export async function replayFailedWebhookDeliveries(input: {
  workspaceId: string;
  endpointId: string;
  since: Date;
  statuses?: BulkReplayStatus[];
  limit?: number;
  caller?: DeveloperCaller;
}): Promise<{ queued: number; skipped: number; hasMore: boolean }> {
  await assertDeveloperAccess(input.workspaceId, "webhooks:write", input.caller);
  const endpoint = await getWebhookEndpoint({
    workspaceId: input.workspaceId,
    id: input.endpointId,
  });
  if (!endpoint.enabled) {
    throw new WebhookRefusal("endpointOff", ApiError.conflict("This endpoint is switched off."));
  }
  if (Number.isNaN(input.since.getTime())) throw ApiError.badRequest("Invalid `since`.");
  const limit = Math.min(Math.max(input.limit ?? BULK_REPLAY_LIMIT, 1), BULK_REPLAY_LIMIT);
  const statuses = input.statuses?.length ? input.statuses : (["dead_letter", "failed"] as const);
  await enforcePersistentRateLimit(`webhook-replay-bulk:${endpoint.id}`, BULK_REPLAY_RATE);

  const since = input.since.toISOString();
  const events = Array.isArray(endpoint.events) ? (endpoint.events as string[]) : [];
  if (events.length === 0) return { queued: 0, skipped: 0, hasMore: false };

  const queuedIds: string[] = [];
  let skipped = 0;
  let scanned = 0;
  let hasMore = false;
  let after: { at: string; id: string } | null = null;

  while (queuedIds.length < limit && scanned < SCAN_LIMIT) {
    const size = limit - queuedIds.length;
    const batch: { rows: number; skipped: number; last: { at: string; id: string } | null; ids: string[] } =
      await db.transaction(async (tx) => {
        const found = await tx
          .select({ delivery: webhookDeliveries, at: sql<string>`${webhookDeliveries.createdAt}::text` })
          .from(webhookDeliveries)
          .where(
            and(
              eq(webhookDeliveries.workspaceId, input.workspaceId),
              eq(webhookDeliveries.endpointId, endpoint.id),
              inArray(webhookDeliveries.status, [...statuses]),
              inArray(webhookDeliveries.event, events),
              sql`${webhookDeliveries.createdAt} >= ${since}::timestamptz`,
              sql`${webhookDeliveries.replayOfId} is null`,
              sql`not (${webhookDeliveries.payload} ? 'purged')`,
              sql`not exists (
                select 1 from webhook_deliveries as replay
                where replay.endpoint_id = ${endpoint.id} and replay.created_at >= ${since}::timestamptz
                  and replay.replay_of_id = ${webhookDeliveries.id} and replay.status <> 'dead_letter'
              )`,
              after
                ? sql`(${webhookDeliveries.createdAt}, ${webhookDeliveries.id}) > (${after.at}::timestamptz, ${after.id}::uuid)`
                : undefined,
            ),
          )
          .orderBy(webhookDeliveries.createdAt, webhookDeliveries.id)
          .limit(size)
          .for("update", { skipLocked: true });

        const send: WebhookDelivery[] = [];
        for (const { delivery } of found) {
          if (!(await replayRefusal(tx, endpoint, delivery))) send.push(delivery);
        }
        const inserted = send.length
          ? await tx
              .insert(webhookDeliveries)
              .values(
                send.map((original) => ({
                  workspaceId: original.workspaceId,
                  endpointId: original.endpointId,
                  event: original.event,
                  payload: original.payload,
                  status: "pending",
                  replayOfId: original.id,
                  bulkReplay: true,
                })),
              )
              .onConflictDoNothing()
              .returning({ id: webhookDeliveries.id, replayOfId: webhookDeliveries.replayOfId })
          : [];
        const retrying = inserted.flatMap((row) => row.replayOfId ?? []);
        if (retrying.length) {
          await tx
            .update(webhookDeliveries)
            // No `deadLetteredAt`: this is not a failure to count against the endpoint.
            .set({ status: "dead_letter", nextRetryAt: null, lastError: "Replaced by a replay.", updatedAt: new Date() })
            .where(and(inArray(webhookDeliveries.id, retrying), eq(webhookDeliveries.status, "failed")));
        }
        const last = found.at(-1);
        return {
          rows: found.length,
          skipped: found.length - send.length,
          last: last ? { at: last.at, id: last.delivery.id } : null,
          ids: inserted.map((row) => row.id),
        };
      });
    queuedIds.push(...batch.ids);
    skipped += batch.skipped;
    scanned += batch.rows;
    after = batch.last;
    hasMore = batch.rows === size;
    if (batch.rows < size) break;
  }

  if (queuedIds.length > 0 && !endpoint.pausedAt) {
    keepAlive(dispatchDueWebhooks(10, queuedIds.slice(0, 10)).catch((err) =>
      log.error({ err, endpointId: endpoint.id }, "bulk replay: immediate dispatch failed"),
    ), "dispatchDueWebhooks");
  }
  return { queued: queuedIds.length, skipped, hasMore };
}
