import "server-only";

import { and, eq } from "drizzle-orm";

import { calendarFeeds, db, interviews } from "@harly/db";

import { recordIntegrationSuccess } from "@/features/integrations/health/repository";
import { getFreeBusy as googleFreeBusy } from "@/lib/gcal/client";
import { getWorkspaceGCalConfig, recordGCalCallFailure } from "@/lib/gcal/config";
import {
  cancelInterviewGCalEvent,
  gcalEventIdForInterview,
  syncInterviewToGCal,
  updateInterviewGCalEvent,
  type GCalFailure,
} from "@/lib/gcal/sync";

import { cancelInterviewOutlookEvent, upsertInterviewOutlookEvent } from "@/lib/outlook/events";

import { readCalendars, combineCalendars } from "./busy";
import type { Busy } from "./ics";
import { calendarWriter, connectedAccounts, type CalendarProvider } from "./writer";

/**
 * One calendar contract for every provider. `workspace` is the calendar the
 * workspace connected; a `member` is their own calendar: what the workspace
 * connection may read of it, and their private feed address.
 */

export type { Busy, CalendarProvider };
export type CalendarSubject = { kind: "workspace" } | { kind: "member"; userId: string };
export type BusyResult = {
  subject: CalendarSubject;
  busy: Busy[];
} & (
  | { status: "ok" | "stale" | "not_connected" }
  /** Never free. `wasReadable`: it answered before, so its blocks are now unknown. */
  | { status: "unreadable"; wasReadable: boolean }
);
export type CalendarRef = { provider: CalendarProvider; eventId: string };
export type CalendarFailure = "not_connected" | "needs_reconnect" | "transient" | "rejected";

/** The workspace calendar. Never throws. */
async function workspaceBusy(workspaceId: string, from: Date, to: Date): Promise<BusyResult> {
  const subject: CalendarSubject = { kind: "workspace" };
  try {
    const config = await getWorkspaceGCalConfig(workspaceId);
    if (!config) return { subject, status: "not_connected", busy: [] };
    const startedAt = new Date();
    try {
      const busy = await googleFreeBusy(config.oauth2Client, config.calendarId, from, to);
      await recordIntegrationSuccess(workspaceId, "gcal", { startedAt });
      return {
        subject,
        status: "ok",
        busy: busy.map((block) => ({ start: new Date(block.start), end: new Date(block.end) })),
      };
    } catch (error) {
      await recordGCalCallFailure(workspaceId, error);
    }
  } catch {
    // Not knowing whether there is a calendar is not knowing what is on it.
  }
  return { subject, status: "unreadable", wasReadable: false, busy: [] };
}

/**
 * Busy time of each subject, in the order given. Never throws, and a calendar
 * that cannot be read is `unreadable`, never free. It checks no permission.
 */
export async function getFreeBusy(input: {
  workspaceId: string;
  subjects: CalendarSubject[];
  from: Date;
  to: Date;
}): Promise<BusyResult[]> {
  const { workspaceId, subjects, from, to } = input;
  const userIds = subjects.flatMap((subject) => (subject.kind === "member" ? [subject.userId] : []));
  const calendars = readCalendars({ workspaceId, userIds, from, to }).catch(() => null);
  return Promise.all(
    subjects.map(async (subject): Promise<BusyResult> => {
      if (subject.kind === "workspace") return workspaceBusy(workspaceId, from, to);
      const all = await calendars;
      if (!all) return { subject, status: "unreadable", wasReadable: false, busy: [] };
      const state = combineCalendars(all.get(subject.userId) ?? []);
      if (state.status === "not_connected") return { subject, status: "not_connected", busy: [] };
      if (state.status === "unreadable") {
        return { subject, status: "unreadable", wasReadable: state.wasReadable, busy: [...(state.busy ?? [])] };
      }
      return { subject, status: state.status, busy: [...state.busy] };
    }),
  );
}

/**
 * The calendar an interview's event lives in: where it already is, otherwise
 * the workspace's writer. `ref` is null while there is no event.
 */
export async function calendarTarget(
  workspaceId: string,
  interview: { gcalEventId: string | null; outlookEventId: string | null },
): Promise<{ provider: CalendarProvider; ref: CalendarRef | null } | null> {
  const { write, google } = await calendarWriter(workspaceId);
  if (interview.gcalEventId) {
    // Disconnected Google: the old event is out of reach, and a second one
    // elsewhere would not remove it.
    return google
      ? { provider: "google_calendar", ref: { provider: "google_calendar", eventId: interview.gcalEventId } }
      : null;
  }
  if (interview.outlookEventId) {
    const usable = write === "outlook_calendar" || (await connectedAccounts(db, workspaceId)).outlook !== null;
    return usable
      ? { provider: "outlook_calendar", ref: { provider: "outlook_calendar", eventId: interview.outlookEventId } }
      : null;
  }
  return write ? { provider: write, ref: null } : null;
}

/** The id of the Google event an interview gets, stored or not. */
export function calendarRefFor(interviewId: string): CalendarRef {
  return { provider: "google_calendar", eventId: gcalEventIdForInterview(interviewId) };
}

/**
 * Create the interview's event, or change the one it has. Safe to repeat: one
 * event per interview. The id, and a new join link, are stored on the interview.
 */
export async function upsertCalendarEvent(input: {
  workspaceId: string;
  interviewId: string;
  ref?: CalendarRef;
  /** Where to create it; without it, the workspace's writer. */
  provider?: CalendarProvider;
  title: string;
  /** What the candidate may read. */
  description?: string;
  start: Date;
  durationMins: number;
  timeZone: string;
  attendees: string[];
  location?: string;
  /** Google only: Outlook events never start an online meeting. */
  conference?: "google_meet" | "none";
}): Promise<
  { ok: true; ref: CalendarRef; joinUrl?: string } | { ok: false; reason: CalendarFailure }
> {
  const { ref, provider, title, conference, attendees, ...event } = input;
  const target = ref?.provider ?? provider ?? (await calendarWriter(input.workspaceId)).write;
  if (!target) return { ok: false, reason: "not_connected" };
  if (target === "outlook_calendar") {
    const result = await upsertInterviewOutlookEvent({
      workspaceId: input.workspaceId,
      interviewId: input.interviewId,
      fields: {
        subject: title,
        description: input.description,
        start: input.start,
        durationMins: input.durationMins,
        location: input.location,
        // Sent even when empty: leaving it out would keep whoever was there.
        attendees,
      },
    });
    if (!result.ok) return result;
    return { ok: true, ref: { provider: target, eventId: result.eventId ?? "" } };
  }
  const common = {
    ...event,
    summary: title,
    attendees: attendees.length > 0 ? attendees : undefined,
  };
  if (ref) {
    // As for Outlook: an empty list clears the guests of an existing event.
    common.attendees = attendees;
    let reason: GCalFailure = "transient";
    let joinUrl: string | undefined;
    const ok = await updateInterviewGCalEvent({
      ...common,
      gcalEventId: ref.eventId,
      conferenceData: conference === "google_meet",
      onResult: (result) => {
        if (result.ok) joinUrl = result.meetLink;
        else reason = result.reason;
      },
    });
    return ok ? { ok: true, ref, ...(joinUrl ? { joinUrl } : {}) } : { ok: false, reason };
  }
  let reason: GCalFailure = "transient";
  const result = await syncInterviewToGCal({
    ...common,
    mode: conference === "google_meet" ? "video" : undefined,
    onResult: (outcome) => {
      if (!outcome.ok) reason = outcome.reason;
    },
  });
  if (!result.ok) {
    return {
      ok: false,
      reason:
        result.reason === "not_connected"
          ? "not_connected"
          : result.reason === "invalid_grant"
            ? "needs_reconnect"
            : reason,
    };
  }
  return {
    ok: true,
    ref: { provider: "google_calendar", eventId: result.eventId },
    ...(result.meetLink ? { joinUrl: result.meetLink } : {}),
  };
}

/** Remove an event. One already gone counts as removed. */
export async function cancelCalendarEvent(input: {
  workspaceId: string;
  ref: CalendarRef;
  /** When known, its stored id is cleared; otherwise it is found by the event id. */
  interviewId?: string;
}): Promise<{ ok: boolean; reason?: Exclude<CalendarFailure, "rejected"> }> {
  const { workspaceId, ref } = input;
  const column = ref.provider === "google_calendar" ? interviews.gcalEventId : interviews.outlookEventId;
  const interviewId =
    input.interviewId ??
    (
      await db
        .select({ id: interviews.id })
        .from(interviews)
        .where(and(eq(interviews.workspaceId, workspaceId), eq(column, ref.eventId)))
        .limit(1)
    )[0]?.id ??
    "";
  if (ref.provider === "outlook_calendar") {
    const result = await cancelInterviewOutlookEvent({
      workspaceId,
      interviewId,
      eventId: ref.eventId || null,
    });
    if (result.ok) return { ok: true };
    return { ok: false, reason: result.reason === "rejected" ? "transient" : result.reason };
  }
  let reason: GCalFailure = "transient";
  const ok = await cancelInterviewGCalEvent({
    workspaceId,
    interviewId,
    gcalEventId: ref.eventId,
    onResult: (result) => {
      if (!result.ok) reason = result.reason;
    },
  });
  if (ok) return { ok };
  const failure = reason as GCalFailure;
  return { ok, reason: failure === "rejected" ? "transient" : failure };
}

/** Where events are written and which busy time is read. */
export async function calendarCapabilities(workspaceId: string): Promise<{
  write: CalendarProvider | null;
  busySources: ("google" | "outlook" | "ics_feed" | "harly")[];
}> {
  const [{ write, google }, accounts, [feed]] = await Promise.all([
    calendarWriter(workspaceId),
    connectedAccounts(db, workspaceId),
    db
      .select({ id: calendarFeeds.id })
      .from(calendarFeeds)
      .where(eq(calendarFeeds.workspaceId, workspaceId))
      .limit(1),
  ]);
  return {
    write,
    busySources: [
      "harly",
      ...(google ? (["google"] as const) : []),
      ...(accounts.outlook && accounts.readMembers ? (["outlook"] as const) : []),
      ...(feed ? (["ics_feed"] as const) : []),
    ],
  };
}
