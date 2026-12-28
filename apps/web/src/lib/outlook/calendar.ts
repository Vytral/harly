import "server-only";

import { IntegrationHttpError } from "@/features/integrations/health/model";

/**
 * The Microsoft Graph calls of the calendar: events, free/busy and the account
 * type. Errors carry the status and Graph's error code only, never the body,
 * which can quote addresses and subjects.
 */

const GRAPH_API = "https://graph.microsoft.com/v1.0";
const TIMEOUT_MS = 10_000;
/** A property of our own on each event, so a create whose answer was lost is found again. */
export const INTERVIEW_PROPERTY = "String {6f1c1c0e-5a0e-4f6e-9a55-7d0a3b9f2c41} Name harlyInterviewId";
/** getSchedule takes at most 20 addresses and 62 days a call. */
export const SCHEDULE_BATCH = 20;
export const SCHEDULE_DAYS = 40;

export class GraphError extends IntegrationHttpError {
  constructor(
    status: number,
    readonly code: string,
    readonly retryAfterSec: number | null,
  ) {
    super(`Microsoft Graph API ${status} ${code}`, status, code ? [code] : []);
    this.name = "GraphError";
  }
}

export function retryAfterSeconds(header: string | null, now = Date.now()): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, Math.ceil(seconds));
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, Math.ceil((date - now) / 1000));
}

async function graph<T>(
  accessToken: string,
  path: string,
  init: { method?: string; body?: unknown; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<T> {
  const timeout = AbortSignal.timeout(init.timeoutMs ?? TIMEOUT_MS);
  const res = await fetch(path.startsWith("https://") ? path : `${GRAPH_API}${path}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      // Ids that survive the event being moved between folders.
      Prefer: 'IdType="ImmutableId", outlook.timezone="UTC"',
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
  });
  if (!res.ok) {
    let code = "";
    try {
      const payload = (await res.json()) as { error?: { code?: unknown } };
      if (typeof payload.error?.code === "string") code = payload.error.code.slice(0, 80);
    } catch {
      // Not every failure has a JSON body.
    }
    throw new GraphError(res.status, code, retryAfterSeconds(res.headers.get("retry-after")));
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export type GraphEvent = {
  id: string;
  start?: { dateTime: string };
  end?: { dateTime: string };
};

export type EventFields = {
  subject?: string;
  /** Plain text the candidate may read. */
  description?: string;
  start?: Date;
  durationMins?: number;
  attendees?: string[];
  location?: string;
};

const dateTime = (date: Date) => ({ dateTime: date.toISOString().replace("Z", ""), timeZone: "UTC" });

/** Never an online meeting: the video link is made by the video provider and only mirrored here. */
function eventBody(fields: EventFields): Record<string, unknown> {
  return {
    ...(fields.subject ? { subject: fields.subject } : {}),
    ...(fields.description !== undefined
      ? { body: { contentType: "text", content: fields.description } }
      : {}),
    ...(fields.start && fields.durationMins
      ? {
          start: dateTime(fields.start),
          end: dateTime(new Date(fields.start.getTime() + fields.durationMins * 60_000)),
        }
      : {}),
    ...(fields.location !== undefined ? { location: { displayName: fields.location } } : {}),
    ...(fields.attendees
      ? {
          attendees: fields.attendees.map((address) => ({
            emailAddress: { address },
            type: "required",
          })),
        }
      : {}),
  };
}

const eventsPath = (calendarId: string | null) =>
  calendarId ? `/me/calendars/${encodeURIComponent(calendarId)}/events` : "/me/events";

export function createCalendarEvent(
  accessToken: string,
  calendarId: string | null,
  input: EventFields & { transactionId: string; interviewId: string },
): Promise<GraphEvent> {
  const { transactionId, interviewId, ...fields } = input;
  return graph(accessToken, eventsPath(calendarId), {
    method: "POST",
    body: {
      ...eventBody(fields),
      transactionId,
      singleValueExtendedProperties: [{ id: INTERVIEW_PROPERTY, value: interviewId }],
    },
  });
}

export function updateCalendarEvent(
  accessToken: string,
  eventId: string,
  fields: EventFields,
): Promise<GraphEvent> {
  return graph(accessToken, `/me/events/${encodeURIComponent(eventId)}`, {
    method: "PATCH",
    body: eventBody(fields),
  });
}

/** An organizer's delete sends the cancellation to the attendees. One already gone counts as removed. */
export async function deleteCalendarEvent(accessToken: string, eventId: string): Promise<void> {
  try {
    await graph(accessToken, `/me/events/${encodeURIComponent(eventId)}`, { method: "DELETE" });
  } catch (error) {
    if (!isGone(error)) throw error;
  }
}

export function isGone(error: unknown): boolean {
  return error instanceof GraphError && (error.status === 404 || error.status === 410);
}

/** More calendars than this are not searched, and then nobody can say there is no event. */
const MAX_CALENDARS = 50;

/** The calendars Harly could have been told to write to. */
async function writableCalendarIds(accessToken: string): Promise<string[]> {
  const data = await graph<{ value?: { id: string }[]; "@odata.nextLink"?: string }>(
    accessToken,
    `/me/calendars?${new URLSearchParams({ $filter: "canEdit eq true", $select: "id", $top: String(MAX_CALENDARS) })}`,
  );
  if (data["@odata.nextLink"]) throw new GraphError(413, "TooManyCalendars", null);
  return (data.value ?? []).map((calendar) => calendar.id);
}

async function findIn(
  accessToken: string,
  calendarId: string | null,
  interviewId: string,
): Promise<GraphEvent | null> {
  const filter = `singleValueExtendedProperties/Any(ep: ep/id eq '${INTERVIEW_PROPERTY}' and ep/value eq '${interviewId.replaceAll("'", "''")}')`;
  const query = new URLSearchParams({ $filter: filter, $select: "id,start,end", $top: "1" });
  const data = await graph<{ value?: GraphEvent[] }>(
    accessToken,
    `${eventsPath(calendarId)}?${query}`,
  );
  return data.value?.[0] ?? null;
}

/**
 * The interview's tagged event: in the chosen calendar, else in every other one
 * the account can write to, since the choice may have changed since the create.
 * Null only when all of them answered.
 */
export async function findInterviewEvent(
  accessToken: string,
  calendarId: string | null,
  interviewId: string,
): Promise<GraphEvent | null> {
  const chosen = await findIn(accessToken, calendarId, interviewId).catch((error: unknown) => {
    // The chosen calendar itself was deleted.
    if (calendarId && isGone(error)) return null;
    throw error;
  });
  if (chosen) return chosen;
  for (const id of await writableCalendarIds(accessToken)) {
    if (id === calendarId) continue;
    const found = await findIn(accessToken, id, interviewId);
    if (found) return found;
  }
  return null;
}

export type OutlookAccountKind = "work" | "personal" | "unknown";

/** Personal Microsoft accounts offer the consumer meeting service and have no directory to ask. */
export async function readAccountKind(
  accessToken: string,
  signal?: AbortSignal,
): Promise<OutlookAccountKind> {
  const calendar = await graph<{ allowedOnlineMeetingProviders?: string[] }>(
    accessToken,
    "/me/calendar?$select=allowedOnlineMeetingProviders",
    { signal, timeoutMs: 5_000 },
  );
  const providers = calendar.allowedOnlineMeetingProviders ?? [];
  if (providers.includes("teamsForBusiness")) return "work";
  return providers.includes("skypeForConsumer") ? "personal" : "unknown";
}

/** `tentative` and out of office are busy; `free` and working elsewhere are not. */
const BUSY_STATUS = new Set(["tentative", "busy", "oof", "unknown"]);

const utc = (value: string) => new Date(/(Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value}Z`);

type ScheduleItem = { status?: string; start?: { dateTime: string }; end?: { dateTime: string } };

export type ScheduleAnswer = { busy: { start: Date; end: Date }[] } | { unreadable: true };

function busyOf(items: ScheduleItem[]) {
  return items.flatMap((item) => {
    if (!BUSY_STATUS.has(item.status ?? "unknown") || !item.start || !item.end) return [];
    const block = { start: utc(item.start.dateTime), end: utc(item.end.dateTime) };
    return block.end > block.start ? [block] : [];
  });
}

/**
 * Busy time of other people of the same organization (work or school accounts
 * only). Only start and end are kept; Graph also sends subjects, dropped here.
 * One answer per address, in lower case; an address left out is unreadable.
 */
export async function getSchedule(
  accessToken: string,
  addresses: string[],
  from: Date,
  to: Date,
  signal?: AbortSignal,
): Promise<Map<string, ScheduleAnswer>> {
  const data = await graph<{
    value?: { scheduleId?: string; error?: unknown; scheduleItems?: ScheduleItem[] }[];
  }>(accessToken, "/me/calendar/getSchedule", {
    method: "POST",
    signal,
    body: { schedules: addresses, startTime: dateTime(from), endTime: dateTime(to), availabilityViewInterval: 30 },
  });
  return new Map(
    (data.value ?? []).flatMap((schedule) => {
      if (!schedule.scheduleId) return [];
      const answer: ScheduleAnswer =
        schedule.error || !schedule.scheduleItems
          ? { unreadable: true }
          : { busy: busyOf(schedule.scheduleItems) };
      return [[schedule.scheduleId.toLowerCase(), answer] as const];
    }),
  );
}

/** The connected account's own busy time, which works for personal accounts too. */
export async function getOwnBusy(
  accessToken: string,
  from: Date,
  to: Date,
  signal?: AbortSignal,
): Promise<{ start: Date; end: Date }[]> {
  type Page = { value?: (ScheduleItem & { showAs?: string; isCancelled?: boolean })[]; "@odata.nextLink"?: string };
  const query = new URLSearchParams({
    startDateTime: from.toISOString(),
    endDateTime: to.toISOString(),
    $select: "start,end,showAs,isCancelled",
    $top: "500",
  });
  const busy: { start: Date; end: Date }[] = [];
  let next: string | undefined = `/me/calendarView?${query}`;
  for (let page = 0; next; page += 1) {
    // A part of a calendar is not the calendar: never offer what was not read.
    if (page === 10) throw new GraphError(413, "TooManyEvents", null);
    const data: Page = await graph(accessToken, next, { signal });
    busy.push(
      ...busyOf((data.value ?? []).filter((event) => !event.isCancelled).map((event) => ({ ...event, status: event.showAs }))),
    );
    next = data["@odata.nextLink"];
    if (next && !next.startsWith(`${GRAPH_API}/`)) throw new GraphError(502, "BadNextLink", null);
  }
  return busy;
}
