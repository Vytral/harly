import "server-only";

import { createHash } from "node:crypto";

import { and, asc, eq, gte, inArray, lt, lte, ne, or, sql } from "drizzle-orm";

import {
  calendarBusyCache,
  db,
  interviewerAvailability,
  interviewerAvailabilityExceptions,
  interviewParticipants,
  interviews,
  member,
  user,
  workspaceSettings,
  type WeeklyAvailability,
} from "@harly/db";

import { localDateKey, normalizeTimeZone } from "@/features/reports/window";
import { getMemberPermissions } from "@/features/workspaces/member-permissions";
import { logAuditEvent } from "@/lib/audit-log";
import { combineCalendars, readCalendars, relevantSources } from "@/lib/calendar/busy";
import { withoutInterval } from "@/lib/calendar/intervals";
import { connectedAccounts } from "@/lib/calendar/writer";

import {
  availabilityInputSchema,
  DEFAULT_MAX_PER_DAY,
  defaultHoursInputSchema,
  resolveHours,
  resolveTimeZone,
  weeklySchema,
  type AvailabilityErrorCode,
  type AvailabilityInput,
  type AvailabilityView,
  type DefaultHoursInput,
  type HoursSource,
  type StoredException,
  type TimeZoneSource,
} from "./availability-shared";
import { liveHolds, type LiveHold } from "./holds";
import { bookingRulesSchema, bookingWindow, MAX_PEOPLE } from "./rules";
import { computeSlots, type BusyInterval, type CalendarState, type SlotPerson } from "./slots";
import { countBookings, loadRange, shiftDateKey } from "./time";

export const PREVIEW_DURATION_MINS = 45;
const PREVIEW_SPANS = 6;

export class AvailabilityError extends Error {
  constructor(readonly code: AvailabilityErrorCode) {
    super(code);
    this.name = "AvailabilityError";
  }
}

export type AvailabilityContext = { workspaceId: string; actorUserId: string };

type Database = Pick<typeof db, "select">;

/** External calendars, per person; anyone absent has none connected. */
export type ExternalCalendars = (input: {
  workspaceId: string;
  userIds: string[];
  from: Date;
  to: Date;
}) => Promise<ReadonlyMap<string, CalendarState>>;

/**
 * The members' own calendars. With `database` (a booking transaction) only what
 * was last read is used: nothing is downloaded while locks are held.
 */
const ownCalendars =
  (database?: Database): ExternalCalendars =>
  async (input) => {
    const all = await readCalendars({ ...input, cached: database });
    return new Map([...all].map(([userId, sources]) => [userId, combineCalendars(sources)]));
  };

/**
 * Read the calendars again just before a booking takes its locks, so the check
 * inside the transaction sees what is on them now.
 */
export async function refreshExternalCalendars(input: {
  workspaceId: string;
  userIds: string[];
  window: { from: Date; to: Date };
}): Promise<void> {
  const { workspaceId, userIds } = input;
  await readCalendars({ workspaceId, userIds, ...loadRange(input.window), maxAgeMs: 30_000 });
}

/**
 * The interview being moved is on its people's calendars too: its own time is
 * not a conflict with itself.
 */
async function ownEntry(database: Database, workspaceId: string, interviewId: string) {
  const rows = await database
    .select({
      startsAt: interviews.scheduledAt,
      durationMins: interviews.durationMins,
      leadId: interviews.interviewerId,
      participantId: interviewParticipants.userId,
    })
    .from(interviews)
    .leftJoin(interviewParticipants, eq(interviewParticipants.interviewId, interviews.id))
    .where(and(eq(interviews.workspaceId, workspaceId), eq(interviews.id, interviewId)));
  const [first] = rows;
  if (!first) return null;
  return {
    start: first.startsAt,
    end: new Date(first.startsAt.getTime() + first.durationMins * 60_000),
    userIds: new Set(rows.flatMap((row) => [row.leadId, row.participantId])),
  };
}

export type LoadedSlotPeople = {
  /** Requested people who are not active members are absent. */
  people: Map<string, SlotPerson>;
  /** For staff only: "using default hours". */
  sources: Map<string, { hours: HoursSource; timeZone: TimeZoneSource; notShared?: true }>;
};

/**
 * Held times count toward the daily and weekly limits, or two invitations
 * could each hold a time that only one of them could ever book. One invitation
 * books once, so it counts once per day and per week.
 */
function withHeld(
  counts: ReturnType<typeof countBookings>,
  holds: readonly LiveHold[],
  timeZone: string,
) {
  const perInvitation = new Map<string, Date[]>();
  for (const hold of holds) {
    perInvitation.set(hold.invitationId, [...(perInvitation.get(hold.invitationId) ?? []), hold.start]);
  }
  for (const starts of perInvitation.values()) {
    const own = countBookings(starts, timeZone);
    for (const day of own.perDay.keys()) counts.perDay.set(day, (counts.perDay.get(day) ?? 0) + 1);
    for (const week of own.perWeek.keys()) counts.perWeek.set(week, (counts.perWeek.get(week) ?? 0) + 1);
  }
  return counts;
}

function ignoring(calendar: CalendarState, own: { start: Date; end: Date } | null): CalendarState {
  if (!own || calendar.status === "not_connected" || !calendar.busy) return calendar;
  return { ...calendar, busy: withoutInterval(calendar.busy, own) };
}

/**
 * The `people` input of `computeSlots` for up to 20 members, in a fixed number
 * of queries. It checks no permission: the caller (listing, booking, preview)
 * has already authorised the request. It never reads time off notes.
 *
 * Inside a booking transaction, pass it as `database` after taking the locks.
 */
export async function loadSlotPeople(input: {
  workspaceId: string;
  userIds: readonly string[];
  window: { from: Date; to: Date };
  /** The interview being rescheduled. */
  excludeInterviewId?: string;
  /** The invitation being booked, so its own holds do not block it. */
  excludeInvitationId?: string;
  externalCalendars?: ExternalCalendars;
  database?: Database;
}): Promise<LoadedSlotPeople> {
  const database = input.database ?? db;
  const { workspaceId } = input;
  const requested = [...new Set(input.userIds)];
  if (requested.length > MAX_PEOPLE) throw new RangeError("Too many people to schedule.");
  const result: LoadedSlotPeople = { people: new Map(), sources: new Map() };
  if (requested.length === 0) return result;

  const members = await database
    .select({
      userId: member.userId,
      profileWeekly: user.weeklyAvailability,
      profileZone: user.timezone,
      ownZone: interviewerAvailability.timeZone,
      ownWeekly: interviewerAvailability.weekly,
      maxPerDay: interviewerAvailability.maxPerDay,
      maxPerWeek: interviewerAvailability.maxPerWeek,
      checkExternal: interviewerAvailability.checkExternal,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .leftJoin(
      interviewerAvailability,
      and(
        eq(interviewerAvailability.workspaceId, member.organizationId),
        eq(interviewerAvailability.userId, member.userId),
      ),
    )
    .where(
      and(
        eq(member.organizationId, workspaceId),
        eq(member.status, "active"),
        inArray(member.userId, requested),
      ),
    );
  const ids = members.map((row) => row.userId);
  if (ids.length === 0) return result;

  const { from, to } = loadRange(input.window);
  // Exception dates are local to each person, so take a day or two either side.
  const firstDate = shiftDateKey(localDateKey(from, "UTC"), -2);
  const lastDate = shiftDateKey(localDateKey(to, "UTC"), 2);
  const external = input.externalCalendars ?? ownCalendars(input.database);

  const [moving, settings, exceptions, booked, holds, calendars] = await Promise.all([
    input.excludeInterviewId ? ownEntry(database, workspaceId, input.excludeInterviewId) : null,
    database
      .select({
        timeZone: workspaceSettings.timezone,
        weekly: workspaceSettings.schedulingDefaultHours,
      })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.organizationId, workspaceId)),
    database
      .select({
        userId: interviewerAvailabilityExceptions.userId,
        dateFrom: interviewerAvailabilityExceptions.dateFrom,
        dateTo: interviewerAvailabilityExceptions.dateTo,
        kind: interviewerAvailabilityExceptions.kind,
        startMinute: interviewerAvailabilityExceptions.startMinute,
        endMinute: interviewerAvailabilityExceptions.endMinute,
      })
      .from(interviewerAvailabilityExceptions)
      .where(
        and(
          eq(interviewerAvailabilityExceptions.workspaceId, workspaceId),
          inArray(interviewerAvailabilityExceptions.userId, ids),
          gte(interviewerAvailabilityExceptions.dateTo, firstDate),
          lte(interviewerAvailabilityExceptions.dateFrom, lastDate),
        ),
      ),
    database
      .select({
        id: interviews.id,
        startsAt: interviews.scheduledAt,
        durationMins: interviews.durationMins,
        bufferBeforeMins: interviews.bufferBeforeMins,
        bufferAfterMins: interviews.bufferAfterMins,
        leadId: interviews.interviewerId,
        participantId: interviewParticipants.userId,
      })
      .from(interviews)
      .leftJoin(
        interviewParticipants,
        and(
          eq(interviewParticipants.interviewId, interviews.id),
          ne(interviewParticipants.role, "observer"),
          inArray(interviewParticipants.userId, ids),
        ),
      )
      .where(
        and(
          eq(interviews.workspaceId, workspaceId),
          ne(interviews.status, "canceled"),
          gte(interviews.scheduledAt, from),
          lt(interviews.scheduledAt, to),
          or(
            inArray(interviews.interviewerId, ids),
            sql`${interviewParticipants.userId} is not null`,
          ),
          input.excludeInterviewId ? ne(interviews.id, input.excludeInterviewId) : undefined,
        ),
      ),
    liveHolds({
      workspaceId,
      userIds: ids,
      from,
      to,
      excludeInvitationId: input.excludeInvitationId,
      database,
    }),
    external({
      workspaceId,
      userIds: members.filter((row) => row.checkExternal !== false).map((row) => row.userId),
      from,
      to,
    }),
  ]);

  // One entry per person and interview, whether they lead it, sit on it or both.
  const interviewsOf = new Map(ids.map((id) => [id, new Map<string, (typeof booked)[number]>()]));
  for (const row of booked) {
    for (const id of [row.leadId, row.participantId]) {
      if (id) interviewsOf.get(id)?.set(row.id, row);
    }
  }

  for (const row of members) {
    const zone = resolveTimeZone({
      own: row.ownZone,
      profile: row.profileZone,
      workspace: settings[0]?.timeZone,
    });
    const hours = resolveHours({
      own: row.ownWeekly,
      profile: row.profileWeekly,
      workspace: settings[0]?.weekly,
    });
    const own = [...interviewsOf.get(row.userId)!.values()];
    const busy: BusyInterval[] = own.map((interview) => ({
      start: interview.startsAt,
      end: new Date(interview.startsAt.getTime() + interview.durationMins * 60_000),
      bufferBeforeMins: interview.bufferBeforeMins,
      bufferAfterMins: interview.bufferAfterMins,
    }));
    for (const hold of holds) {
      if (hold.userId === row.userId) busy.push({ start: hold.start, end: hold.end });
    }
    result.people.set(row.userId, {
      timeZone: zone.timeZone,
      weekly: hours.weekly,
      exceptions: exceptions.filter((exception) => exception.userId === row.userId),
      busy,
      calendar: ignoring(
        calendars.get(row.userId) ?? { status: "not_connected" },
        moving?.userIds.has(row.userId) ? moving : null,
      ),
      ...withHeld(
        countBookings(own.map((interview) => interview.startsAt), zone.timeZone),
        holds.filter((hold) => hold.userId === row.userId),
        zone.timeZone,
      ),
      maxPerDay: row.maxPerDay ?? DEFAULT_MAX_PER_DAY,
      maxPerWeek: row.maxPerWeek,
    });
    result.sources.set(row.userId, {
      hours: hours.source,
      timeZone: zone.source,
      ...(row.checkExternal === false ? { notShared: true as const } : {}),
    });
  }
  return result;
}

/** Yourself with either interview permission; a colleague only as an interview manager. */
async function authorize(ctx: AvailabilityContext, userId: string): Promise<void> {
  const permissions = await getMemberPermissions(ctx.workspaceId, ctx.actorUserId);
  const allowed =
    permissions.includes("interviews:manage") ||
    (userId === ctx.actorUserId && permissions.includes("interviews:feedback"));
  if (!allowed) throw new AvailabilityError("forbidden");
}

async function activeMember(database: Database, workspaceId: string, userId: string) {
  const [row] = await database
    .select({
      name: user.name,
      profileWeekly: user.weeklyAvailability,
      profileZone: user.timezone,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, workspaceId),
        eq(member.userId, userId),
        eq(member.status, "active"),
      ),
    )
    .limit(1);
  if (!row) throw new AvailabilityError("not_found");
  return row;
}

async function readStored(database: Database, workspaceId: string, userId: string, now: Date) {
  const [row] = await database
    .select({
      timeZone: interviewerAvailability.timeZone,
      weekly: interviewerAvailability.weekly,
      maxPerDay: interviewerAvailability.maxPerDay,
      maxPerWeek: interviewerAvailability.maxPerWeek,
      checkExternal: interviewerAvailability.checkExternal,
    })
    .from(interviewerAvailability)
    .where(
      and(
        eq(interviewerAvailability.workspaceId, workspaceId),
        eq(interviewerAvailability.userId, userId),
      ),
    );
  const exceptions: StoredException[] = await database
    .select({
      dateFrom: interviewerAvailabilityExceptions.dateFrom,
      dateTo: interviewerAvailabilityExceptions.dateTo,
      kind: interviewerAvailabilityExceptions.kind,
      startMinute: interviewerAvailabilityExceptions.startMinute,
      endMinute: interviewerAvailabilityExceptions.endMinute,
      note: interviewerAvailabilityExceptions.note,
    })
    .from(interviewerAvailabilityExceptions)
    .where(
      and(
        eq(interviewerAvailabilityExceptions.workspaceId, workspaceId),
        eq(interviewerAvailabilityExceptions.userId, userId),
        // Yesterday in UTC is still today somewhere.
        gte(interviewerAvailabilityExceptions.dateTo, shiftDateKey(localDateKey(now, "UTC"), -1)),
      ),
    )
    .orderBy(
      asc(interviewerAvailabilityExceptions.dateFrom),
      asc(interviewerAvailabilityExceptions.dateTo),
      asc(interviewerAvailabilityExceptions.startMinute),
      asc(interviewerAvailabilityExceptions.kind),
      asc(interviewerAvailabilityExceptions.note),
    );
  return {
    timeZone: row?.timeZone ?? null,
    weekly: row?.weekly ?? null,
    maxPerDay: row?.maxPerDay ?? null,
    maxPerWeek: row?.maxPerWeek ?? null,
    exceptions,
    checkExternal: row?.checkExternal ?? true,
  };
}

/** A fingerprint of what is stored, so no column is needed to spot a newer save. */
function versionOf(stored: unknown): string {
  // jsonb does not keep key order.
  const canonical = JSON.stringify(stored, (_, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );
  return createHash("sha256").update(canonical).digest("hex");
}

/** What is read of one person's calendars, for them and their managers. */
async function calendarsOf(workspaceId: string, userId: string, window: { from: Date; to: Date }) {
  const all = await readCalendars({ workspaceId, userIds: [userId], ...loadRange(window) });
  return relevantSources(all.get(userId) ?? []).map(({ source, status }) => ({ source, status }));
}

/** Start to end of each run of bookable slots on one local day. */
async function previewSpans(workspaceId: string, userId: string, now: Date) {
  const rules = bookingRulesSchema.parse({
    v: 1,
    type: "screening",
    mode: "video",
    durationMins: PREVIEW_DURATION_MINS,
    groups: [{ mode: "all", userIds: [userId] }],
  });
  const window = bookingWindow(rules, now);
  const [{ people }, [settings], [own]] = await Promise.all([
    loadSlotPeople({ workspaceId, userIds: [userId], window }),
    db
      .select({ timeZone: workspaceSettings.timezone })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.organizationId, workspaceId)),
    db
      .select({ checkExternal: interviewerAvailability.checkExternal })
      .from(interviewerAvailability)
      .where(
        and(
          eq(interviewerAvailability.workspaceId, workspaceId),
          eq(interviewerAvailability.userId, userId),
        ),
      ),
  ]);
  const person = people.get(userId);
  if (!person) return { preview: [], calendars: [] };
  // After the load above, so this is what it has just read.
  const calendars = own?.checkExternal === false ? [] : await calendarsOf(workspaceId, userId, window);
  const { slots } = computeSlots({
    window,
    segments: [rules],
    stepMins: rules.stepMins,
    gridTimeZone: normalizeTimeZone(settings?.timeZone),
    calendarPolicy: rules.calendarOutagePolicy,
    people,
    candidateBusy: [],
  });
  const spans: { startsAt: Date; endsAt: Date }[] = [];
  for (const slot of slots) {
    const last = spans[spans.length - 1];
    if (
      last &&
      slot.startsAt <= last.endsAt &&
      localDateKey(slot.startsAt, person.timeZone) === localDateKey(last.startsAt, person.timeZone)
    ) {
      last.endsAt = slot.endsAt;
    } else {
      if (spans.length === PREVIEW_SPANS) break;
      spans.push({ startsAt: slot.startsAt, endsAt: slot.endsAt });
    }
  }
  return {
    calendars,
    preview: spans.map((span) => ({
      startsAt: span.startsAt.toISOString(),
      endsAt: span.endsAt.toISOString(),
    })),
  };
}

export async function getAvailability(
  ctx: AvailabilityContext,
  userId: string,
  { now = new Date() }: { now?: Date } = {},
): Promise<AvailabilityView> {
  await authorize(ctx, userId);
  const person = await activeMember(db, ctx.workspaceId, userId);
  const [accounts, stored, [settings], { preview, calendars }] = await Promise.all([
    connectedAccounts(db, ctx.workspaceId),
    readStored(db, ctx.workspaceId, userId, now),
    db
      .select({
        timeZone: workspaceSettings.timezone,
        weekly: workspaceSettings.schedulingDefaultHours,
      })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.organizationId, ctx.workspaceId)),
    previewSpans(ctx.workspaceId, userId, now),
  ]);
  const hours = (own: WeeklyAvailability | null) =>
    resolveHours({ own, profile: person.profileWeekly, workspace: settings?.weekly });
  const zone = (own: string | null) =>
    resolveTimeZone({ own, profile: person.profileZone, workspace: settings?.timeZone });
  return {
    userId,
    name: person.name,
    version: versionOf(stored),
    stored,
    hours: hours(stored.weekly),
    zone: zone(stored.timeZone),
    inheritedHours: hours(null),
    inheritedZone: zone(null),
    calendars,
    workspaceReads: accounts.readMembers && (accounts.google || accounts.outlook !== null),
    preview,
  };
}

/**
 * Replace someone's interview hours, limits and time off. Interviews already on
 * the calendar are not touched; the change applies to times offered from now on.
 * The public profile's weekly availability is never written.
 */
export async function saveAvailability(
  ctx: AvailabilityContext,
  userId: string,
  input: AvailabilityInput,
  { now = new Date() }: { now?: Date } = {},
): Promise<AvailabilityView> {
  await authorize(ctx, userId);
  const parsed = availabilityInputSchema.safeParse(input);
  if (!parsed.success) throw new AvailabilityError("invalid");
  const { version, exceptions, checkExternal, ...hours } = parsed.data;
  // Nobody refuses or agrees for somebody else.
  const values =
    userId === ctx.actorUserId && checkExternal !== undefined ? { ...hours, checkExternal } : hours;
  const { workspaceId } = ctx;

  await db.transaction(async (tx) => {
    const lockKey = `availability:${workspaceId}:${userId}`;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
    await activeMember(tx, workspaceId, userId);
    if (versionOf(await readStored(tx, workspaceId, userId, now)) !== version) {
      throw new AvailabilityError("conflict");
    }
    await tx
      .insert(interviewerAvailability)
      .values({ workspaceId, userId, ...values })
      .onConflictDoUpdate({
        target: [interviewerAvailability.workspaceId, interviewerAvailability.userId],
        set: { ...values, updatedAt: new Date() },
      });
    if ("checkExternal" in values && values.checkExternal === false) {
      await tx
        .delete(calendarBusyCache)
        .where(
          and(
            eq(calendarBusyCache.workspaceId, workspaceId),
            eq(calendarBusyCache.userId, userId),
            inArray(calendarBusyCache.provider, ["google", "outlook"]),
          ),
        );
    }
    // Past time off goes too: nothing reads it and its notes are personal.
    await tx
      .delete(interviewerAvailabilityExceptions)
      .where(
        and(
          eq(interviewerAvailabilityExceptions.workspaceId, workspaceId),
          eq(interviewerAvailabilityExceptions.userId, userId),
        ),
      );
    if (exceptions.length > 0) {
      await tx
        .insert(interviewerAvailabilityExceptions)
        .values(exceptions.map((exception) => ({ ...exception, workspaceId, userId })));
    }
  });

  if (userId !== ctx.actorUserId) {
    await logAuditEvent({
      workspaceId,
      actorId: ctx.actorUserId,
      action: "interview_availability.updated",
      resourceType: "user",
      resourceId: userId,
      severity: "info",
    });
  }
  return getAvailability(ctx, userId, { now });
}

export type DefaultHoursView = {
  version: string;
  /** Null: Monday to Friday, 09:00 to 17:00. */
  weekly: WeeklyAvailability | null;
};

async function readDefaultHours(database: Database, workspaceId: string) {
  const [row] = await database
    .select({ weekly: workspaceSettings.schedulingDefaultHours })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId));
  const parsed = weeklySchema.safeParse(row?.weekly);
  const weekly: WeeklyAvailability | null = parsed.success ? parsed.data : null;
  return { version: versionOf(row?.weekly ?? null), weekly };
}

async function requireSettingsEdit(ctx: AvailabilityContext) {
  const permissions = await getMemberPermissions(ctx.workspaceId, ctx.actorUserId);
  if (!permissions.includes("settings:edit")) throw new AvailabilityError("forbidden");
}

export async function getDefaultHours(ctx: AvailabilityContext): Promise<DefaultHoursView> {
  await requireSettingsEdit(ctx);
  return readDefaultHours(db, ctx.workspaceId);
}

export async function saveDefaultHours(
  ctx: AvailabilityContext,
  input: DefaultHoursInput,
): Promise<DefaultHoursView> {
  await requireSettingsEdit(ctx);
  const parsed = defaultHoursInputSchema.safeParse(input);
  if (!parsed.success) throw new AvailabilityError("invalid");
  const { version, weekly } = parsed.data;
  const { workspaceId } = ctx;

  await db.transaction(async (tx) => {
    // The row lock needs a row.
    await tx.insert(workspaceSettings).values({ organizationId: workspaceId }).onConflictDoNothing();
    await tx
      .select({ id: workspaceSettings.organizationId })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.organizationId, workspaceId))
      .for("update");
    if ((await readDefaultHours(tx, workspaceId)).version !== version) {
      throw new AvailabilityError("conflict");
    }
    await tx
      .update(workspaceSettings)
      .set({ schedulingDefaultHours: weekly, updatedAt: new Date() })
      .where(eq(workspaceSettings.organizationId, workspaceId));
  });

  await logAuditEvent({
    workspaceId,
    actorId: ctx.actorUserId,
    action: "settings.scheduling_default_hours_updated",
    severity: "info",
  });
  return readDefaultHours(db, workspaceId);
}
