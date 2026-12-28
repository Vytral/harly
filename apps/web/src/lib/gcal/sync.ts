import "server-only";

import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";

import { db, interviews } from "@harly/db";

import { safeErrorFields } from "@/features/integrations/health/model";
import { recordIntegrationSuccess } from "@/features/integrations/health/repository";
import {
  getWorkspaceGCalConfig,
  recordGCalCallFailure,
} from "@/lib/gcal/config";
import {
  createEvent,
  deleteEvent,
  getEvent,
  updateEvent,
} from "@/lib/gcal/client";
import { createLogger } from "@/lib/logger";

const log = createLogger("gcal-sync");

/**
 * Google Calendar event IDs are the idempotency key for interview creation.
 * Google only accepts base32hex characters (a-v and 0-9) for client IDs;
 * UUIDs and a human-readable `harly-` prefix are therefore not safe here.
 */
export function gcalEventIdForInterview(interviewId: string): string {
  return `harl${createHash("sha256").update(interviewId).digest("hex")}`;
}

/**
 * Create a Google Calendar event for a new interview and store the event ID
 * back on the interview row. The database interview is the source of truth:
 * calendar failure is returned as a typed warning instead of rejecting the
 * already-created interview.
 */
export type GCalSyncResult =
  | { ok: true; eventId: string; meetLink?: string }
  | { ok: false; reason: "not_connected" | "invalid_grant" | "failed" };

export async function syncInterviewToGCal(opts: {
  workspaceId: string;
  interviewId: string;
  summary: string;
  description?: string;
  start: Date;
  durationMins: number;
  attendees?: string[];
  location?: string;
  mode?: string;
  timeZone?: string;
  onResult?: (outcome: GCalOutcome) => void;
}): Promise<GCalSyncResult> {
  try {
    const startedAt = new Date();
    const config = await getWorkspaceGCalConfig(opts.workspaceId);
    if (!config) return { ok: false, reason: "not_connected" };

    const eventId = gcalEventIdForInterview(opts.interviewId);
    let event;
    try {
      event = await createEvent(config.oauth2Client, config.calendarId, {
        id: eventId,
        summary: opts.summary,
        description: opts.description,
        start: opts.start,
        durationMins: opts.durationMins,
        attendees: opts.attendees,
        location: opts.location,
        conferenceData: opts.mode === "video",
        timeZone: opts.timeZone ?? "UTC",
      });
    } catch (error) {
      // A timeout can happen after Google committed the event but before Harly
      // persisted gcalEventId. Re-read the deterministic event instead of
      // creating a second invitation.
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("Google Calendar API 409")) throw error;
      event = await getEvent(config.oauth2Client, config.calendarId, eventId);
    }

    const update: Record<string, unknown> = { gcalEventId: event.id };
    if (event.hangoutLink) {
      update.meetLink = event.hangoutLink;
    }

    await db
      .update(interviews)
      .set(update)
      .where(
        and(
          eq(interviews.id, opts.interviewId),
          eq(interviews.workspaceId, opts.workspaceId),
        ),
      );
    await recordIntegrationSuccess(opts.workspaceId, "gcal", { startedAt });
    return {
      ok: true,
      eventId: event.id,
      meetLink: event.hangoutLink,
    };
  } catch (err) {
    log.error({ err: safeErrorFields(err) }, "[gcal-sync] Failed to create event");
    const reconnect = await recordGCalCallFailure(opts.workspaceId, err);
    opts.onResult?.({ ok: false, reason: failureOf(err, reconnect) });
    if (reconnect) {
      return { ok: false, reason: "invalid_grant" };
    }
    return { ok: false, reason: "failed" };
  }
}

export type GCalFailure = "not_connected" | "needs_reconnect" | "transient" | "rejected";

/** How an update or cancel went, for the caller that needs more than a boolean. */
type GCalOutcome = { ok: true; meetLink?: string } | { ok: false; reason: GCalFailure };

/** A request Google will not accept however often it is sent. */
function failureOf(error: unknown, reconnect: boolean): GCalFailure {
  if (reconnect) return "needs_reconnect";
  const message = error instanceof Error ? error.message : String(error);
  return /Google Calendar API (400|404|410|422)\b/.test(message) ? "rejected" : "transient";
}

/**
 * Fire-and-forget: cancel or delete the GCal event when interview is canceled.
 */
export async function cancelInterviewGCalEvent(opts: {
  workspaceId: string;
  interviewId: string;
  gcalEventId: string;
  onResult?: (outcome: GCalOutcome) => void;
}): Promise<boolean> {
  try {
    const startedAt = new Date();
    const config = await getWorkspaceGCalConfig(opts.workspaceId);
    if (!config) {
      opts.onResult?.({ ok: false, reason: "not_connected" });
      return false;
    }

    await deleteEvent(config.oauth2Client, config.calendarId, opts.gcalEventId);

    await db
      .update(interviews)
      .set({ gcalEventId: null })
      .where(
        and(
          eq(interviews.id, opts.interviewId),
          eq(interviews.workspaceId, opts.workspaceId),
        ),
      );
    await recordIntegrationSuccess(opts.workspaceId, "gcal", { startedAt });
    return true;
  } catch (err) {
    log.error({ err: safeErrorFields(err) }, "[gcal-sync] Failed to cancel event");
    const reconnect = await recordGCalCallFailure(opts.workspaceId, err);
    opts.onResult?.({ ok: false, reason: failureOf(err, reconnect) });
    return false;
  }
}

/**
 * Fire-and-forget: update the GCal event when interview is rescheduled.
 */
export async function updateInterviewGCalEvent(opts: {
  workspaceId: string;
  /** Stored back with the Meet link when the update created one. */
  interviewId?: string;
  gcalEventId: string;
  summary?: string;
  /** What the candidate may read. Never the internal notes. */
  description?: string;
  start?: Date;
  durationMins?: number;
  attendees?: string[];
  location?: string;
  status?: "confirmed" | "cancelled";
  timeZone?: string;
  /** Attach a Google Meet link to an event that has none (phone to video). */
  conferenceData?: boolean;
  onResult?: (outcome: GCalOutcome) => void;
}): Promise<boolean> {
  try {
    const startedAt = new Date();
    const config = await getWorkspaceGCalConfig(opts.workspaceId);
    if (!config) {
      opts.onResult?.({ ok: false, reason: "not_connected" });
      return false;
    }

    const event = await updateEvent(
      config.oauth2Client,
      config.calendarId,
      opts.gcalEventId,
      {
        summary: opts.summary,
        description: opts.description,
        conferenceData: opts.conferenceData,
        start: opts.start,
        durationMins: opts.durationMins,
        attendees: opts.attendees,
        location: opts.location,
        status: opts.status,
        timeZone: opts.timeZone ?? "UTC",
      },
    );
    if (opts.conferenceData && opts.interviewId && event.hangoutLink) {
      await db
        .update(interviews)
        .set({ meetLink: event.hangoutLink })
        .where(
          and(
            eq(interviews.id, opts.interviewId),
            eq(interviews.workspaceId, opts.workspaceId),
          ),
        );
    }
    await recordIntegrationSuccess(opts.workspaceId, "gcal", { startedAt });
    opts.onResult?.({ ok: true, meetLink: event.hangoutLink });
    return true;
  } catch (err) {
    log.error({ err: safeErrorFields(err) }, "[gcal-sync] Failed to update event");
    // One event that is gone says nothing about the connection.
    const gone = /Google Calendar API (404|410)\b/.test(err instanceof Error ? err.message : "");
    const reconnect = gone ? false : await recordGCalCallFailure(opts.workspaceId, err);
    opts.onResult?.({ ok: false, reason: failureOf(err, reconnect) });
    return false;
  }
}
