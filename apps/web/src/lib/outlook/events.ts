import "server-only";

import { createHash } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";

import { db, interviews } from "@harly/db";

import { safeErrorFields } from "@/features/integrations/health/model";
import { recordIntegrationSuccess } from "@/features/integrations/health/repository";
import { blockProvider, providerBlocked } from "@/lib/calendar/backoff";
import { createLogger } from "@/lib/logger";

import {
  createCalendarEvent,
  deleteCalendarEvent,
  findInterviewEvent,
  GraphError,
  isGone,
  updateCalendarEvent,
  type EventFields,
  type GraphEvent,
} from "./calendar";
import { getWorkspaceOutlookConfig, recordOutlookCallFailure, type OutlookConfig } from "./config";

/**
 * The interview's event in the workspace's Outlook calendar. Exactly one per
 * interview: changes take a lock on the interview, the create carries a Graph
 * `transactionId`, and each event is tagged so a lost answer is found again.
 */

const log = createLogger("outlook-events");

export type OutlookFailure = "not_connected" | "needs_reconnect" | "transient" | "rejected";

export type OutlookResult =
  | { ok: true; eventId: string | null }
  | { ok: false; reason: OutlookFailure };

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function withInterviewLock<T>(interviewId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('harly:outlook-event'), hashtext(${interviewId}))`,
    );
    return work(tx);
  });
}

async function current(tx: Tx, workspaceId: string, interviewId: string) {
  const [row] = await tx
    .select({ status: interviews.status, eventId: interviews.outlookEventId })
    .from(interviews)
    .where(and(eq(interviews.id, interviewId), eq(interviews.workspaceId, workspaceId)));
  return row ?? null;
}

const store = (tx: Tx, workspaceId: string, interviewId: string, eventId: string | null) =>
  tx
    .update(interviews)
    .set({ outlookEventId: eventId })
    .where(and(eq(interviews.id, interviewId), eq(interviews.workspaceId, workspaceId)));

/** Runs one change with a usable connection, and records how it went. */
async function connected(
  workspaceId: string,
  work: (config: OutlookConfig) => Promise<OutlookResult>,
): Promise<OutlookResult> {
  let config: OutlookConfig | null = null;
  try {
    const startedAt = new Date();
    config = await getWorkspaceOutlookConfig(workspaceId);
    // The caller only comes here when Outlook holds or should hold the event.
    if (!config) return { ok: false, reason: "needs_reconnect" };
    if (await providerBlocked(workspaceId, "outlook")) return { ok: false, reason: "transient" };
    const result = await work(config);
    if (result.ok) await recordIntegrationSuccess(workspaceId, "outlook", { startedAt });
    return result;
  } catch (error) {
    log.error({ err: safeErrorFields(error) }, "[outlook-events] Calendar change failed");
    if (error instanceof GraphError && error.status === 429) {
      await blockProvider(workspaceId, "outlook", error.retryAfterSec);
    }
    const reconnect = await recordOutlookCallFailure(workspaceId, error, config?.refreshTokenCiphertext);
    const rejected =
      error instanceof GraphError && [400, 404, 410, 422].includes(error.status);
    return { ok: false, reason: reconnect ? "needs_reconnect" : rejected ? "rejected" : "transient" };
  }
}

/** A replacement for an event deleted by hand needs an id of its own. */
const transactionId = (interviewId: string, replaced: string | null) =>
  replaced
    ? `harly-${interviewId}-${createHash("sha256").update(replaced).digest("hex").slice(0, 16)}`
    : `harly-${interviewId}`;

/** An event a lost answer left behind. Not finding out is not a reason to fail the create. */
async function lost(config: OutlookConfig, interviewId: string): Promise<GraphEvent | null> {
  try {
    return await findInterviewEvent(config.accessToken, config.calendarId, interviewId);
  } catch (error) {
    if (error instanceof GraphError && (error.status === 401 || error.status === 429)) throw error;
    log.warn({ err: safeErrorFields(error) }, "[outlook-events] Could not look for an earlier event");
    return null;
  }
}

async function create(
  config: OutlookConfig,
  interviewId: string,
  fields: EventFields,
  replaced: string | null,
): Promise<string> {
  const existing = await lost(config, interviewId);
  if (existing) {
    await updateCalendarEvent(config.accessToken, existing.id, fields);
    return existing.id;
  }
  let event: GraphEvent;
  try {
    event = await createCalendarEvent(config.accessToken, config.calendarId, {
      ...fields,
      interviewId,
      transactionId: transactionId(interviewId, replaced),
    });
  } catch (error) {
    if (!(error instanceof GraphError && error.status === 409)) throw error;
    const made = await findInterviewEvent(config.accessToken, config.calendarId, interviewId);
    if (!made) throw error;
    event = made;
  }
  // Graph answers a repeated transaction with the first event, at its old time.
  const stored = event.start?.dateTime;
  if (stored && fields.start && Date.parse(`${stored.slice(0, 19)}Z`) !== Math.floor(fields.start.getTime() / 1000) * 1000) {
    await updateCalendarEvent(config.accessToken, event.id, fields);
  }
  return event.id;
}

/**
 * Create the interview's event, or bring the existing one up to date. An
 * interview that is no longer scheduled gets no new event.
 */
export function upsertInterviewOutlookEvent(input: {
  workspaceId: string;
  interviewId: string;
  fields: EventFields;
}): Promise<OutlookResult> {
  const { workspaceId, interviewId, fields } = input;
  return connected(workspaceId, (config) =>
    withInterviewLock(interviewId, async (tx): Promise<OutlookResult> => {
      const row = await current(tx, workspaceId, interviewId);
      if (!row || row.status !== "scheduled") return { ok: true, eventId: row?.eventId ?? null };
      if (row.eventId) {
        try {
          await updateCalendarEvent(config.accessToken, row.eventId, fields);
          return { ok: true, eventId: row.eventId };
        } catch (error) {
          if (!isGone(error)) throw error;
          // Deleted by hand: Harly's interview is the truth, so it comes back.
        }
      }
      const eventId = await create(config, interviewId, fields, row.eventId);
      await store(tx, workspaceId, interviewId, eventId);
      return { ok: true, eventId };
    }),
  );
}

/**
 * Remove the event. Waits for a create in flight and removes what it made.
 * `eventId` covers an interview row that is already gone. With no id at all the
 * tagged event is looked for: a create whose answer was lost may have left one,
 * with the candidate invited. Not being able to look is a failure to retry.
 */
export function cancelInterviewOutlookEvent(input: {
  workspaceId: string;
  interviewId: string;
  eventId?: string | null;
}): Promise<OutlookResult> {
  const { workspaceId, interviewId } = input;
  return connected(workspaceId, (config) =>
    withInterviewLock(interviewId, async (tx): Promise<OutlookResult> => {
      const row = await current(tx, workspaceId, interviewId);
      const eventId =
        row?.eventId ??
        input.eventId ??
        (await findInterviewEvent(config.accessToken, config.calendarId, interviewId))?.id;
      if (!eventId) return { ok: true, eventId: null };
      await deleteCalendarEvent(config.accessToken, eventId);
      await store(tx, workspaceId, interviewId, null);
      return { ok: true, eventId: null };
    }),
  );
}
