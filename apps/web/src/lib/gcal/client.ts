import "server-only";

import type { OAuth2Client } from "google-auth-library";

import { providerHttpError } from "@/features/integrations/health/model";
import { retryAfterSeconds } from "@/lib/outlook/calendar";

const CALENDAR_API = "https://www.googleapis.com/calendar/v3";

type CalendarListEntry = {
  id: string;
  summary: string;
  primary?: boolean;
  accessRole: string;
};

type CalendarEvent = {
  id: string;
  htmlLink: string;
  status: string;
  summary?: string;
  start?: { dateTime?: string };
  end?: { dateTime?: string };
  hangoutLink?: string;
  conferenceData?: {
    entryPoints?: Array<{
      uri?: string;
      label?: string;
      entryPointType?: string;
    }>;
  };
};

/**
 * Google answered 200 but could not read the calendar (a per-calendar error such
 * as notFound or forbidden), or left the calendar out of the response. The
 * caller must treat availability as unknown, not as free.
 */
export class GoogleCalendarFreeBusyError extends Error {
  readonly reasons: readonly string[];

  constructor(reason: string) {
    super(`Google Calendar free/busy could not be read: ${reason}`);
    this.name = "GoogleCalendarFreeBusyError";
    this.reasons = [reason];
  }
}

/** A provider that never answers must not hold whoever waits. */
const REQUEST_TIMEOUT_MS = 10_000;

/** The token exchange has no way to be aborted: it is only waited for so long. */
async function accessToken(client: OAuth2Client): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const { token } = await Promise.race([
      client.getAccessToken(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Google token request timed out")), REQUEST_TIMEOUT_MS);
      }),
    ]);
    if (!token) throw new Error("Failed to obtain Google access token");
    return token;
  } finally {
    clearTimeout(timer);
  }
}

async function gcalFetch<T>(
  client: OAuth2Client,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const token = await accessToken(client);

  const res = await fetch(`${CALENDAR_API}${path}`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });

  if (!res.ok) {
    throw Object.assign(providerHttpError("Google Calendar API", res.status, await res.text()), {
      retryAfterSec: retryAfterSeconds(res.headers?.get("retry-after") ?? null),
    });
  }

  return res.json() as Promise<T>;
}

export async function listCalendars(
  client: OAuth2Client,
): Promise<CalendarListEntry[]> {
  const data = await gcalFetch<{
    items?: CalendarListEntry[];
  }>(client, "/users/me/calendarList?minAccessRole=writer");
  return data.items ?? [];
}

export async function createEvent(
  client: OAuth2Client,
  calendarId: string,
  event: {
    /** Stable Google event id used to make retries safe after a timeout. */
    id?: string;
    summary: string;
    description?: string;
    start: Date;
    durationMins: number;
    attendees?: string[];
    location?: string;
    conferenceData?: boolean;
    timeZone?: string;
  },
): Promise<CalendarEvent> {
  const startIso = event.start.toISOString();
  const endIso = new Date(
    event.start.getTime() + event.durationMins * 60_000,
  ).toISOString();

  const timeZone = event.timeZone ?? "UTC";

  const body: Record<string, unknown> = {
    id: event.id,
    summary: event.summary,
    description: event.description,
    location: event.location,
    start: { dateTime: startIso, timeZone },
    end: { dateTime: endIso, timeZone },
    attendees: event.attendees?.map((email) => ({ email })),
    reminders: { useDefault: true },
  };

  if (event.conferenceData) {
    body.conferenceData = {
      createRequest: {
        requestId: crypto.randomUUID(),
        conferenceSolutionKey: { type: "hangoutsMeet" },
      },
    };
  }

  const qs = event.conferenceData
    ? "sendUpdates=all&conferenceDataVersion=1"
    : "sendUpdates=all";

  return gcalFetch<CalendarEvent>(
    client,
    `/calendars/${encodeURIComponent(calendarId)}/events?${qs}`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

/** Read an event by its deterministic id after an idempotent create conflict. */
export async function getEvent(
  client: OAuth2Client,
  calendarId: string,
  eventId: string,
): Promise<CalendarEvent> {
  return gcalFetch<CalendarEvent>(
    client,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
  );
}

export async function updateEvent(
  client: OAuth2Client,
  calendarId: string,
  eventId: string,
  updates: {
    summary?: string;
    description?: string;
    start?: Date;
    durationMins?: number;
    attendees?: string[];
    location?: string;
    status?: "confirmed" | "cancelled";
    timeZone?: string;
    /** Attach a new Google Meet link to an event that has none. */
    conferenceData?: boolean;
  },
): Promise<CalendarEvent> {
  const timeZone = updates.timeZone ?? "UTC";

  const body: Record<string, unknown> = {};
  if (updates.summary) body.summary = updates.summary;
  if (updates.description !== undefined) body.description = updates.description;
  if (updates.location !== undefined) body.location = updates.location;
  if (updates.status) body.status = updates.status;
  if (updates.attendees) {
    body.attendees = updates.attendees.map((email) => ({ email }));
  }
  if (updates.conferenceData) {
    body.conferenceData = {
      createRequest: {
        requestId: crypto.randomUUID(),
        conferenceSolutionKey: { type: "hangoutsMeet" },
      },
    };
  }
  if (updates.start) {
    const startIso = updates.start.toISOString();
    body.start = { dateTime: startIso, timeZone };
    if (updates.durationMins) {
      const endIso = new Date(
        updates.start.getTime() + updates.durationMins * 60_000,
      ).toISOString();
      body.end = { dateTime: endIso, timeZone };
    }
  }

  return gcalFetch<CalendarEvent>(
    client,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}?sendUpdates=all${updates.conferenceData ? "&conferenceDataVersion=1" : ""}`,
    {
      method: "PATCH",
      body: JSON.stringify(body),
    },
  );
}

export async function deleteEvent(
  client: OAuth2Client,
  calendarId: string,
  eventId: string,
): Promise<void> {
  const token = await accessToken(client);

  const res = await fetch(
    `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}?sendUpdates=all`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
  );

  // 404 and 410 both mean the event is already gone, which is what a delete
  // wants. Treating them as failures made retries loop forever on events the
  // organizer had removed by hand.
  if (!res.ok && res.status !== 410 && res.status !== 404) {
    throw providerHttpError("Google Calendar API", res.status, await res.text());
  }
}

/**
 * Busy intervals for one calendar. Throws `GoogleCalendarFreeBusyError` when
 * Google reports a per-calendar error or omits the calendar, so an unreadable
 * calendar is never mistaken for a free one.
 */
export async function getFreeBusy(
  client: OAuth2Client,
  calendarId: string,
  timeMin: Date,
  timeMax: Date,
): Promise<Array<{ start: string; end: string }>> {
  const data = await gcalFetch<{
    calendars?: Record<
      string,
      {
        busy?: Array<{ start: string; end: string }>;
        errors?: Array<{ domain?: string; reason?: string }>;
      }
    >;
  }>(client, "/freeBusy", {
    method: "POST",
    body: JSON.stringify({
      timeMin: timeMin.toISOString(),
      timeMax: timeMax.toISOString(),
      items: [{ id: calendarId }],
    }),
  });

  const calendar = data.calendars?.[calendarId];
  if (!calendar) throw new GoogleCalendarFreeBusyError("calendar not returned");
  const firstError = calendar.errors?.[0];
  if (firstError) throw new GoogleCalendarFreeBusyError(firstError.reason ?? "unknown");
  return calendar.busy ?? [];
}

/** At most this many calendars go in one free/busy request. */
export const FREE_BUSY_BATCH = 50;

/**
 * Busy intervals of several calendars in one request. A calendar Google reports
 * an error for, or leaves out, is `unreadable`, never free.
 */
export async function getFreeBusyOfMany(
  client: OAuth2Client,
  calendarIds: string[],
  timeMin: Date,
  timeMax: Date,
  signal?: AbortSignal,
): Promise<Map<string, { busy: Array<{ start: string; end: string }> } | { unreadable: true }>> {
  const data = await gcalFetch<{
    calendars?: Record<string, { busy?: Array<{ start: string; end: string }>; errors?: unknown[] }>;
  }>(client, "/freeBusy", {
    method: "POST",
    ...(signal ? { signal } : {}),
    body: JSON.stringify({
      timeMin: timeMin.toISOString(),
      timeMax: timeMax.toISOString(),
      calendarExpansionMax: FREE_BUSY_BATCH,
      items: calendarIds.map((id) => ({ id })),
    }),
  });
  return new Map(
    calendarIds.map((id) => {
      const calendar = data.calendars?.[id];
      return [
        id,
        !calendar || calendar.errors?.length
          ? { unreadable: true as const }
          : { busy: calendar.busy ?? [] },
      ];
    }),
  );
}
