import "server-only";

import { and, eq, isNull, ne, sql } from "drizzle-orm";

import { isDemoMode } from "@harly/config";
import {
  candidates,
  db,
  emailOutbox,
  interviewSyncs,
  interviews,
  jobs,
  organization,
  type Interview,
} from "@harly/db";

import { resolveCandidateReplyTo } from "@/lib/email/reply-to";
import {
  processEmailOutbox,
} from "@/lib/email/outbox-processor";
import { decide } from "@/features/comms/decide";
import { enqueueTeamEmail } from "@/features/comms/enqueue-team-email";
import {
  calendarCapabilities,
  calendarTarget,
  cancelCalendarEvent,
  upsertCalendarEvent,
} from "@/lib/calendar/port";
import {
  cancelInterviewJitsiMeeting,
  syncInterviewToJitsi,
} from "@/lib/jitsi/sync";
import { getWorkspaceJitsiConfig } from "@/lib/jitsi/config";
import { calendarWriter, outlookIsWriter } from "@/lib/calendar/writer";
import { trackInterviewSync } from "@/lib/interviews/sync-ledger";
import { createLogger } from "@/lib/logger";
import { getWorkspaceOutlookConfig } from "@/lib/outlook/config";
import {
  cancelInterviewTeamsMeeting,
  replaceInterviewToTeams,
  syncInterviewToTeams,
} from "@/lib/outlook/teams-sync";
import { getZoomToken } from "@/lib/zoom/config";
import {
  cancelInterviewZoomMeeting,
  replaceInterviewToZoom,
  syncInterviewToZoom,
} from "@/lib/zoom/sync";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { cancelCalBooking, rescheduleCalBooking } from "@/lib/cal/client";
import { getWorkspaceCalConfig } from "@/lib/cal/config";
import { getTranslations } from "@/i18n/server";

import { interviewerNamesHidden } from "@/features/scheduling/names";
import {
  changesWhatCandidateSees,
  touchesCalendarEvent,
  type InterviewChange,
} from "./change";
import {
  queueInterviewEmail,
  resolveInterviewZone,
  type InterviewEmailKind,
} from "./email-queue";
import {
  loadInterviewPeople,
  type InterviewPerson,
} from "./participants";
import {
  deriveMeetLink,
  interviewModeTitle,
  interviewTypeTitle,
} from "./shared";

const log = createLogger("interview-delivery");

type Database = typeof db;

export type MeetingProvider =
  | "auto"
  | "google_meet"
  | "zoom"
  | "teams"
  | "jitsi"
  | "external";

export type InterviewAction = "scheduled" | "updated" | "canceled";

export type DeliveryInput = {
  workspaceId: string;
  actorUserId: string | null;
  /** The row after the change. */
  interview: Interview;
  /** The row before an edit or cancel; carries the provider meeting ids. */
  previous?: Interview;
  /** Who was on the interview before an edit. */
  previousPeople?: InterviewPerson[];
  action: InterviewAction;
  change: InterviewChange;
  meetingProvider?: MeetingProvider;
  /** Send the candidate the invitation, update or cancellation. */
  notifyCandidate: boolean;
  /** Zone from the request (dashboard time picker), when there is one. */
  requestedTimeZone?: string | null;
  /** The zone the candidate chose for this booking; wins over their stored one. */
  candidateTimeZone?: string | null;
  /** Booked on a page Harly does not run (Cal.com): no candidate email, no Harly video meeting, no candidate on the calendar event. */
  externalBooking?: boolean;
  /** Who made the change; a Cal.com webhook must not be echoed back to Cal.com. */
  via?: string;
  /** Throw after recording a provider failure (workflow actions). */
  strict?: boolean;
  /**
   * Finishing a run that died part way: an email already queued for this time
   * (after `since`, when it was moved) is not queued again. Its key would not
   * stop that, it carries a revision that moved.
   */
  resume?: { since?: Date };
  database?: Database;
};

export type DeliveryResult = {
  warnings: string[];
  emailStatus?: "sent" | "failed" | "skipped";
  emailWarning?: string;
  /** The meeting link the candidate was given, after the providers ran. */
  meetLink: string | null;
  /** The link differs from before the change. */
  linkChanged: boolean;
};

type Context = {
  candidateEmail: string | null;
  candidateName: string;
  candidateFirstName: string;
  candidateTimeZone: string | null;
  candidateId: string;
  companyName: string;
  jobTitle: string;
  applicationId: string;
};

async function loadContext(
  workspaceId: string,
  interview: Interview,
  database: Database,
): Promise<Context | null> {
  const [row] = await database
    .select({
      email: candidates.email,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      timezone: candidates.timezone,
      companyName: organization.name,
      jobTitle: jobs.title,
    })
    .from(interviews)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, interviews.candidateId),
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      jobs,
      and(
        eq(jobs.id, interviews.jobId),
        eq(jobs.workspaceId, workspaceId),
        isNull(jobs.deletedAt),
      ),
    )
    .innerJoin(organization, eq(organization.id, workspaceId))
    .where(
      and(
        eq(interviews.id, interview.id),
        eq(interviews.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (!row) return null;
  return {
    candidateEmail: row.email,
    candidateName: `${row.firstName} ${row.lastName}`.trim(),
    candidateFirstName: row.firstName,
    candidateTimeZone: row.timezone,
    candidateId: interview.candidateId,
    companyName: row.companyName,
    jobTitle: row.jobTitle,
    applicationId: interview.applicationId,
  };
}

async function reloadInterview(
  workspaceId: string,
  interviewId: string,
  database: Database,
): Promise<Interview | null> {
  const [row] = await database
    .select()
    .from(interviews)
    .where(
      and(eq(interviews.workspaceId, workspaceId), eq(interviews.id, interviewId)),
    )
    .limit(1);
  return row ?? null;
}

const hasProviderMeeting = (row: Interview | undefined) =>
  Boolean(row?.teamsMeetingId || row?.zoomMeetingId || row?.jitsiRoom);

type Translate = Awaited<ReturnType<typeof getTranslations>>;

type MeetingSource = "none" | "external" | "google_meet" | "zoom" | "teams" | "jitsi" | "kept";

type SyncShared = {
  workspaceId: string;
  strict: boolean;
  database: Database;
  warnings: string[];
  t: Translate;
};

/** Cancel the Zoom/Teams/Jitsi meeting a row owns. True when something was canceled. */
async function cancelProviderMeetings(
  shared: SyncShared,
  row: Interview,
): Promise<void> {
  const common = {
    workspaceId: shared.workspaceId,
    interviewId: row.id,
    operation: "cancel" as const,
    isSuccess: Boolean,
    strict: shared.strict,
    database: shared.database,
  };
  if (row.teamsMeetingId) {
    const teamsMeetingId = row.teamsMeetingId;
    const ok = await trackInterviewSync({
      ...common,
      provider: "microsoft_teams",
      run: () =>
        cancelInterviewTeamsMeeting({
          workspaceId: shared.workspaceId,
          interviewId: row.id,
          teamsMeetingId,
        }),
    });
    if (!ok) shared.warnings.push(shared.t("teamsCancelFailed"));
  }
  if (row.zoomMeetingId) {
    const zoomMeetingId = row.zoomMeetingId;
    const ok = await trackInterviewSync({
      ...common,
      provider: "zoom",
      run: () =>
        cancelInterviewZoomMeeting({
          workspaceId: shared.workspaceId,
          interviewId: row.id,
          zoomMeetingId,
        }),
    });
    if (!ok) shared.warnings.push(shared.t("zoomCancelFailed"));
  }
  if (row.jitsiRoom) {
    const ok = await trackInterviewSync({
      ...common,
      provider: "jitsi",
      run: () =>
        cancelInterviewJitsiMeeting({
          workspaceId: shared.workspaceId,
          interviewId: row.id,
        }),
    });
    if (!ok) shared.warnings.push(shared.t("jitsiCreateFailed"));
  }
}

async function createZoom(shared: SyncShared, row: Interview, summary: string) {
  const ok = await trackInterviewSync({
    workspaceId: shared.workspaceId,
    interviewId: row.id,
    provider: "zoom",
    operation: "upsert",
    run: () =>
      syncInterviewToZoom({
        workspaceId: shared.workspaceId,
        interviewId: row.id,
        summary,
        start: row.scheduledAt,
        durationMins: row.durationMins,
      }),
    isSuccess: Boolean,
    resourceId: (result) => result?.meetingId,
    resourceUrl: (result) => result?.joinUrl,
    strict: shared.strict,
    database: shared.database,
  });
  if (!ok) shared.warnings.push(shared.t("zoomCreateFailed"));
}

async function createTeams(shared: SyncShared, row: Interview, summary: string) {
  const ok = await trackInterviewSync({
    workspaceId: shared.workspaceId,
    interviewId: row.id,
    provider: "microsoft_teams",
    operation: "upsert",
    run: () =>
      syncInterviewToTeams({
        workspaceId: shared.workspaceId,
        interviewId: row.id,
        summary,
        start: row.scheduledAt,
        durationMins: row.durationMins,
      }),
    isSuccess: Boolean,
    resourceId: (result) => result?.meetingId,
    resourceUrl: (result) => result?.joinUrl,
    strict: shared.strict,
    database: shared.database,
  });
  if (!ok) shared.warnings.push(shared.t("teamsCreateFailed"));
}

async function createJitsi(shared: SyncShared, row: Interview) {
  const ok = await trackInterviewSync({
    workspaceId: shared.workspaceId,
    interviewId: row.id,
    provider: "jitsi",
    operation: "upsert",
    run: () =>
      syncInterviewToJitsi({
        workspaceId: shared.workspaceId,
        interviewId: row.id,
      }),
    isSuccess: Boolean,
    resourceId: (result) => result?.room,
    resourceUrl: (result) => result?.joinUrl,
    strict: shared.strict,
    database: shared.database,
  });
  if (!ok) shared.warnings.push(shared.t("jitsiCreateFailed"));
}

/** Move the existing Zoom/Teams meeting: the providers have no update call, so the adapter creates the replacement before deleting the old one. */
async function replaceProviderMeeting(
  shared: SyncShared,
  row: Interview,
  previous: Interview,
  summary: string,
): Promise<void> {
  if (previous.teamsMeetingId) {
    const previousMeetingId = previous.teamsMeetingId;
    const result = await trackInterviewSync({
      workspaceId: shared.workspaceId,
      interviewId: row.id,
      provider: "microsoft_teams",
      operation: "upsert",
      run: () =>
        replaceInterviewToTeams({
          workspaceId: shared.workspaceId,
          interviewId: row.id,
          previousMeetingId,
          previousMeetLink: previous.meetLink,
          summary,
          start: row.scheduledAt,
          durationMins: row.durationMins,
        }),
      isSuccess: (r) => r.ok,
      resourceId: (r) => (r.ok ? r.meetingId : undefined),
      resourceUrl: (r) => (r.ok ? r.joinUrl : undefined),
      strict: shared.strict,
      database: shared.database,
    });
    if (!result.ok) shared.warnings.push(shared.t("teamsReplaceFailed"));
  } else if (previous.zoomMeetingId) {
    const previousMeetingId = previous.zoomMeetingId;
    const result = await trackInterviewSync({
      workspaceId: shared.workspaceId,
      interviewId: row.id,
      provider: "zoom",
      operation: "upsert",
      run: () =>
        replaceInterviewToZoom({
          workspaceId: shared.workspaceId,
          interviewId: row.id,
          previousMeetingId,
          previousMeetLink: previous.meetLink,
          summary,
          start: row.scheduledAt,
          durationMins: row.durationMins,
        }),
      isSuccess: (r) => r.ok,
      resourceId: (r) => (r.ok ? r.meetingId : undefined),
      resourceUrl: (r) => (r.ok ? r.joinUrl : undefined),
      strict: shared.strict,
      database: shared.database,
    });
    if (!result.ok) shared.warnings.push(shared.t("zoomReplaceFailed"));
  }
}

type Connections = {
  zoom: boolean;
  teams: boolean;
  google: boolean;
  jitsi: boolean;
};

/** Meet comes with a Google event, so only where Google holds this one. */
async function loadConnections(workspaceId: string, row: Interview): Promise<Connections> {
  const [zoom, teams, calendar, jitsi] = await Promise.all([
    getZoomToken(workspaceId),
    getWorkspaceOutlookConfig(workspaceId),
    calendarCapabilities(workspaceId),
    getWorkspaceJitsiConfig(workspaceId),
  ]);
  return {
    zoom: Boolean(zoom),
    teams: Boolean(teams),
    google: calendar.write === "google_calendar" || Boolean(row.gcalEventId),
    jitsi: Boolean(jitsi),
  };
}

/**
 * Which provider hosts a new video meeting. Pure so the priority is tested:
 * an explicit link or `external` keeps the recruiter's link; an explicit
 * provider is used when connected; `auto` takes Zoom, Teams, Google Meet,
 * then Jitsi.
 */
export function chooseVideoProvider(input: {
  requested: MeetingProvider;
  hasExplicitLink: boolean;
  connections: Connections;
}): { source: MeetingSource; missing?: "google_meet" | "zoom" | "teams" | "jitsi" | "link" } {
  const { requested, hasExplicitLink, connections } = input;
  if (hasExplicitLink || requested === "external") {
    return hasExplicitLink ? { source: "external" } : { source: "none", missing: "link" };
  }
  const connectedFor = (key: "google_meet" | "zoom" | "teams" | "jitsi") =>
    key === "google_meet"
      ? connections.google
      : key === "zoom"
        ? connections.zoom
        : key === "teams"
          ? connections.teams
          : connections.jitsi;
  if (requested !== "auto") {
    return connectedFor(requested)
      ? { source: requested }
      : { source: "none", missing: requested };
  }
  for (const key of ["zoom", "teams", "google_meet", "jitsi"] as const) {
    if (connectedFor(key)) return { source: key };
  }
  return { source: "none" };
}

/**
 * Bring the video meeting in line with the interview. Returns where the link
 * now comes from. A meeting that already exists is only touched when the time
 * or mode moved; an edit that touches neither leaves it alone.
 */
async function syncMeeting(
  shared: SyncShared,
  input: DeliveryInput,
  row: Interview,
): Promise<MeetingSource> {
  const { previous, change } = input;
  const summary = row.title ?? interviewTypeTitle(await getTranslationsLabels(), row.type);

  if (row.mode !== "video") {
    // Phone and onsite have no meeting. A provider meeting left from an
    // earlier video setting is canceled.
    if (previous && hasProviderMeeting(previous)) {
      await cancelProviderMeetings(shared, previous);
    }
    return "none";
  }

  const hasExplicitLink = deriveMeetLink(row.mode, row.location) !== null;

  if (previous && hasProviderMeeting(previous)) {
    if (hasExplicitLink && change.location) {
      // The recruiter pasted their own link over a provider meeting.
      await cancelProviderMeetings(shared, previous);
      return "external";
    }
    if (change.time || change.mode) {
      if (previous.jitsiRoom) return "jitsi";
      await replaceProviderMeeting(shared, row, previous, summary);
    }
    return previous.zoomMeetingId ? "zoom" : previous.teamsMeetingId ? "teams" : "jitsi";
  }

  const alreadyHasLink =
    previous &&
    previous.mode === "video" &&
    Boolean(previous.meetLink) &&
    !change.mode &&
    !change.location;
  if (alreadyHasLink) return "kept";

  const connections = await loadConnections(shared.workspaceId, row);
  const choice = chooseVideoProvider({
    requested: input.meetingProvider ?? "auto",
    hasExplicitLink,
    connections,
  });

  if (choice.missing === "link") shared.warnings.push(shared.t("externalLinkNeeded"));
  else if (choice.missing === "zoom") shared.warnings.push(shared.t("zoomNotConnected"));
  else if (choice.missing === "teams") shared.warnings.push(shared.t("teamsNotConnected"));
  else if (choice.missing === "jitsi") shared.warnings.push(shared.t("jitsiNotConnected"));
  else if (choice.missing === "google_meet") {
    const { google } = await calendarWriter(shared.workspaceId);
    shared.warnings.push(shared.t(google ? "meetNeedsGoogleCalendar" : "gcalNotConnected"));
  }

  if (choice.source === "zoom") await createZoom(shared, row, summary);
  else if (choice.source === "teams") await createTeams(shared, row, summary);
  else if (choice.source === "jitsi") await createJitsi(shared, row);
  return choice.source;
}

async function getTranslationsLabels() {
  return getTranslations("labels.interviews");
}

const CALENDAR_WARNINGS = {
  google_calendar: {
    needs_reconnect: "gcalNeedsReconnect",
    not_connected: "gcalNotConnected",
    failed: "gcalUpdateFailed",
  },
  outlook_calendar: {
    needs_reconnect: "outlookNeedsReconnect",
    not_connected: "outlookNotConnected",
    failed: "outlookUpdateFailed",
  },
} as const;

/**
 * The calendar event: the interviewers' calendar entry, in the one calendar the
 * workspace writes to (or where the event already is). Whichever tool hosts the
 * video, the join link is its location; Meet is only requested when Google hosts
 * the call. Nothing is attempted without a connection, so a workspace without
 * one gets no permanently failing sync rows.
 */
async function syncCalendarEvent(
  shared: SyncShared,
  input: DeliveryInput,
  row: Interview,
  source: MeetingSource,
  attendees: string[],
  timeZone: string,
): Promise<void> {
  const { previous, change } = input;
  // Without a connection there is nothing to write. The provider choice
  // already warned when Google Meet was asked for explicitly.
  const target = await calendarTarget(shared.workspaceId, {
    gcalEventId: row.gcalEventId ?? previous?.gcalEventId ?? null,
    outlookEventId: row.outlookEventId ?? previous?.outlookEventId ?? null,
  });
  if (!target) return;
  const { provider, ref } = target;
  const tl = await getTranslationsLabels();
  const summary = row.title ?? interviewTypeTitle(tl, row.type);
  const location = row.meetLink ?? row.location ?? undefined;
  const wantsMeet = provider === "google_calendar" && row.mode === "video" && source === "google_meet";
  if (ref && !(touchesCalendarEvent(change) || input.action === "scheduled" || wantsMeet)) return;

  const result = await trackInterviewSync({
    workspaceId: shared.workspaceId,
    interviewId: row.id,
    provider,
    strict: shared.strict,
    database: shared.database,
    operation: "upsert",
    run: () =>
      upsertCalendarEvent({
        workspaceId: shared.workspaceId,
        interviewId: row.id,
        provider,
        ref: ref ?? undefined,
        title: summary,
        // An empty message clears what an existing event said.
        description: row.candidateMessage ?? (ref ? "" : undefined),
        start: row.scheduledAt,
        durationMins: row.durationMins,
        attendees,
        location,
        // Phone to video on Google: the existing event gets its Meet link.
        conference: wantsMeet && !(ref && row.meetLink) ? "google_meet" : "none",
        timeZone,
      }),
    isSuccess: (r) => r.ok,
    resourceId: (r) => (r.ok ? r.ref.eventId || undefined : undefined),
    resourceUrl: (r) => (r.ok ? r.joinUrl : undefined),
  });
  if (!result.ok) {
    const warnings = CALENDAR_WARNINGS[provider];
    shared.warnings.push(
      shared.t(
        !ref && (result.reason === "needs_reconnect" || result.reason === "not_connected")
          ? warnings[result.reason]
          : warnings.failed,
      ),
    );
  }
}

async function cancelCalendarEvents(shared: SyncShared, row: Interview): Promise<void> {
  const events = [
    { provider: "google_calendar" as const, eventId: row.gcalEventId },
    { provider: "outlook_calendar" as const, eventId: row.outlookEventId },
  ].filter((event) => event.eventId);
  // No stored id is not proof of no event: a create may be in flight, or its
  // answer may have been lost.
  if (events.length === 0 && (await outlookMayHold(shared, row.id))) {
    events.push({ provider: "outlook_calendar", eventId: "" });
  }
  for (const { provider, eventId } of events) {
    const { ok } = await trackInterviewSync({
      workspaceId: shared.workspaceId,
      interviewId: row.id,
      provider,
      operation: "cancel",
      run: () =>
        cancelCalendarEvent({
          workspaceId: shared.workspaceId,
          interviewId: row.id,
          ref: { provider, eventId: eventId ?? "" },
        }),
      isSuccess: (r) => r.ok,
      strict: shared.strict,
      database: shared.database,
    });
    if (!ok) shared.warnings.push(shared.t(CALENDAR_WARNINGS[provider].failed));
  }
}

async function outlookMayHold(shared: SyncShared, interviewId: string): Promise<boolean> {
  if (await outlookIsWriter(shared.workspaceId)) return true;
  // Tried while Outlook was the writer, whatever the choice is now.
  const [row] = await shared.database
    .select({ id: interviewSyncs.id })
    .from(interviewSyncs)
    .where(
      and(
        eq(interviewSyncs.workspaceId, shared.workspaceId),
        eq(interviewSyncs.interviewId, interviewId),
        eq(interviewSyncs.provider, "outlook_calendar"),
        ne(interviewSyncs.status, "canceled"),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * Keep the Cal.com booking in step with a change made in Harly. Cal.com is the
 * booking page, so a booking left behind would keep a slot taken and tell the
 * candidate the old time. Best effort: a failure is a warning for the recruiter.
 */
async function syncCalBooking(
  shared: SyncShared,
  input: DeliveryInput,
  row: Interview,
): Promise<void> {
  const uid = (input.previous ?? row).calBookingUid;
  if (!uid || input.via === "cal.com") return;
  const config = await getWorkspaceCalConfig(shared.workspaceId);
  if (!config) return;
  try {
    if (input.action === "canceled") {
      const ok = await cancelCalBooking(config, uid, "Canceled by the hiring team");
      if (!ok) shared.warnings.push(shared.t("calSyncFailed"));
    } else if (input.change.time) {
      const result = await rescheduleCalBooking(config, uid, {
        start: row.scheduledAt,
        reason: "Rescheduled by the hiring team",
      });
      if (!result) {
        shared.warnings.push(shared.t("calSyncFailed"));
      } else if (result.uid !== uid) {
        // Cal.com books the new time under a new uid.
        await shared.database
          .update(interviews)
          .set({ calBookingUid: result.uid })
          .where(eq(interviews.id, row.id));
      }
    }
  } catch (error) {
    log.error(error, "Cal.com booking sync failed");
    shared.warnings.push(shared.t("calSyncFailed"));
  }
}

export type InterviewerEmailAction = "scheduled" | "rescheduled" | "canceled";

async function queuedBefore(
  database: Database,
  interview: Interview,
  since: Date | undefined,
  kind: string,
  to?: { email: string; action: InterviewerEmailAction },
): Promise<boolean> {
  const [row] = await database
    .select({ id: emailOutbox.id })
    .from(emailOutbox)
    .where(
      and(
        eq(emailOutbox.workspaceId, interview.workspaceId),
        eq(emailOutbox.kind, kind),
        sql`${emailOutbox.payload}->>'interviewId' = ${interview.id}`,
        sql`${emailOutbox.payload}->>'scheduledAt' = ${interview.scheduledAt.toISOString()}`,
        since ? sql`${emailOutbox.createdAt} >= ${since.toISOString()}::timestamptz` : undefined,
        to ? sql`${emailOutbox.payload}->>'recipientEmail' = ${to.email}` : undefined,
        // The 24 hour reminder names the same time and is another email.
        to ? sql`${emailOutbox.payload}->>'action' = ${to.action}` : undefined,
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** Queue one email to one interviewer; the calendar entry travels as an ICS. */
async function queueInterviewerEmail(input: {
  /** The people on this change who may be told about it. */
  allowed: ReadonlySet<string>;
  workspaceId: string;
  actorUserId: string | null;
  person: InterviewPerson;
  action: InterviewerEmailAction;
  interview: Interview;
  context: Context;
  timeZone: string;
  panel: string[];
  database: Database;
  resume?: { since?: Date };
}): Promise<void> {
  const { person, interview, context } = input;
  if (!person.email || !input.allowed.has(person.userId)) return;
  if (
    input.resume &&
    (await queuedBefore(input.database, interview, input.resume.since, "interview.interviewer", {
      email: person.email,
      action: input.action,
    }))
  ) {
    return;
  }
  try {
    const tl = await getTranslationsLabels();
    const revision = interview.updatedAt.getTime();
    const outboxId = await enqueueTeamEmail({
      workspaceId: input.workspaceId,
      userId: person.userId,
      mode: "now",
      kind: "interview.interviewer",
      about: {
        type: `interview.${input.action}`,
        applicationId: interview.applicationId,
        candidateId: interview.candidateId,
        jobId: interview.jobId,
        interviewAt: interview.scheduledAt,
      },
      payload: {
        recipientEmail: person.email,
        recipientName: person.name ?? undefined,
        recipientRole: person.role,
        action: input.action,
        candidateName: context.candidateName,
        companyName: context.companyName,
        jobTitle: context.jobTitle,
        interviewType: interviewTypeTitle(tl, interview.type),
        interviewTypeId: interview.type,
        modeId: interview.mode,
        mode: interviewModeTitle(tl, interview.mode),
        scheduledAt: interview.scheduledAt.toISOString(),
        timeZone: input.timeZone,
        location: interview.meetLink ?? interview.location ?? undefined,
        durationMins: interview.durationMins,
        notes: interview.notes ?? undefined,
        panel: input.panel,
        interviewId: interview.id,
        revision,
        candidateUrl: `${getHarlyPublicOrigin()}/dashboard/candidates/${context.candidateId}?application=${context.applicationId}`,
      },
      dedupeKey: `interview:${interview.id}:interviewer:${person.userId}:${input.action}:${interview.scheduledAt.toISOString()}:${revision}`,
      actorId: input.actorUserId,
      database: input.database,
    });
    if (outboxId) {
      await processEmailOutbox({
        ids: [outboxId],
        workspaceId: input.workspaceId,
        database: input.database,
      });
    }
  } catch (error) {
    // The interview is saved and the calendar event exists: a missing
    // internal email must not fail the change.
    log.error(error, "interviewer email failed");
  }
}

/** The candidate email kind for a change, or null when the candidate need not hear about it. */
export function candidateEmailKind(
  action: InterviewAction,
  change: InterviewChange,
  linkChanged: boolean,
): InterviewEmailKind | null {
  if (action === "scheduled") return "interview.scheduled";
  if (action === "canceled") return "interview.canceled";
  return changesWhatCandidateSees(change) || linkChanged
    ? "interview.rescheduled"
    : null;
}

/**
 * Everything that happens after an interview change is saved: the video
 * meeting, the calendar event, the candidate's email and the interviewers'
 * emails. The row is already committed, so a provider failure becomes a
 * warning (and a retryable ledger row), never a rolled-back interview.
 */
export async function runInterviewEffects(
  input: DeliveryInput,
): Promise<DeliveryResult> {
  const database = input.database ?? db;
  const t = await getTranslations("server.interviews.actions");
  const warnings: string[] = [];
  const empty: DeliveryResult = {
    warnings,
    meetLink: input.interview.meetLink,
    linkChanged: false,
  };
  // Public demo: persist locally, never call a provider or send mail.
  if (isDemoMode()) return empty;

  const context = await loadContext(input.workspaceId, input.interview, database);
  if (!context) return empty;
  const shared: SyncShared = {
    workspaceId: input.workspaceId,
    strict: Boolean(input.strict),
    database,
    warnings,
    t,
  };

  const kindForZone: InterviewEmailKind =
    input.action === "scheduled"
      ? "interview.scheduled"
      : input.action === "canceled"
        ? "interview.canceled"
        : "interview.rescheduled";
  const timeZone = await resolveInterviewZone({
    workspaceId: input.workspaceId,
    kind: kindForZone,
    interviewId: input.interview.id,
    requested: input.requestedTimeZone ?? null,
    candidateTimeZone: input.candidateTimeZone ?? context.candidateTimeZone,
    actorId: input.actorUserId,
    database,
  });

  const people = await loadInterviewPeople({
    workspaceId: input.workspaceId,
    interviewId: input.interview.id,
    database,
  });

  const namesHidden = await interviewerNamesHidden({
    workspaceId: input.workspaceId,
    interviewId: input.interview.id,
    database,
  });

  let row = input.interview;
  const previousLink = input.previous?.meetLink ?? null;

  try {
    if (input.action === "canceled") {
      await cancelProviderMeetings(shared, input.previous ?? input.interview);
      await cancelCalendarEvents(shared, input.previous ?? input.interview);
      await syncCalBooking(shared, input, input.interview);
    } else {
      // A booking from Cal.com keeps its own conferencing: Harly creates no meeting.
      const source: MeetingSource = input.externalBooking ? "kept" : await syncMeeting(shared, input, row);
      // Providers write their link onto the row; read it back.
      row = (await reloadInterview(input.workspaceId, row.id, database)) ?? row;
      const attendees = [
        // Cal.com already invited the candidate to its own event. Where names
        // are hidden, the guest list would give them away: the email has the file.
        input.externalBooking || namesHidden ? null : context.candidateEmail,
        ...people.map((person) => person.email),
      ].filter((email): email is string => Boolean(email));
      await syncCalendarEvent(shared, input, row, source, [...new Set(attendees)], timeZone);
      await syncCalBooking(shared, input, row);
      row = (await reloadInterview(input.workspaceId, row.id, database)) ?? row;
      if (
        row.mode === "video" &&
        !row.meetLink &&
        warnings.length === 0 &&
        input.action === "scheduled"
      ) {
        warnings.push(t("noVideoLink"));
      }
    }
  } catch (error) {
    log.error(error, "interview provider side effect failed after commit");
    if (input.strict) throw error;
  }

  const linkChanged = (row.meetLink ?? null) !== previousLink;
  const result: DeliveryResult = {
    warnings,
    meetLink: row.meetLink,
    linkChanged,
  };

  // Candidate.
  const kind = input.notifyCandidate && !input.externalBooking
    ? candidateEmailKind(input.action, input.change, linkChanged)
    : null;
  const alreadySent =
    kind && input.resume ? await queuedBefore(database, row, input.resume.since, kind) : false;
  if (alreadySent) {
    result.emailStatus = "skipped";
  } else if (kind && context.candidateEmail) {
    const tl = await getTranslationsLabels();
    const replyTo = await resolveCandidateReplyTo({
      workspaceId: input.workspaceId,
      applicationId: context.applicationId,
    });
    const queued = await queueInterviewEmail(
      input.workspaceId,
      kind,
      {
        interviewId: row.id,
        revision: row.updatedAt.getTime(),
        candidateEmail: context.candidateEmail,
        candidateName: context.candidateName,
        companyName: context.companyName,
        jobTitle: context.jobTitle,
        interviewType: interviewTypeTitle(tl, row.type),
        interviewTypeId: row.type,
        modeId: row.mode,
        mode: interviewModeTitle(tl, row.mode),
        scheduledAt: row.scheduledAt.toISOString(),
        timeZone,
        location: row.meetLink ?? row.location ?? undefined,
        durationMins: row.durationMins,
        // Only what the team chose to tell the candidate. The internal notes
        // never leave the workspace.
        candidateMessage: row.candidateMessage ?? undefined,
        replyTo,
        interviewerName: namesHidden
          ? undefined
          : (people.find((p) => p.role === "lead")?.name ?? people[0]?.name ?? undefined),
      },
      input.actorUserId ?? undefined,
      timeZone,
      t,
    );
    result.emailStatus = queued.status;
    result.emailWarning = queued.warning;
    if (queued.warning) warnings.push(t("scheduledWithWarning", { warning: queued.warning }));
  } else if (kind && !context.candidateEmail) {
    result.emailStatus = "failed";
    warnings.push(t("noCandidateEmail"));
  } else {
    result.emailStatus = "skipped";
  }

  // Interviewers: always, independent of the candidate email and of Google.
  const panelNames = people.map((p) => p.name).filter((n): n is string => Boolean(n));
  const interviewerAction: InterviewerEmailAction | null =
    input.action === "scheduled"
      ? "scheduled"
      : input.action === "canceled"
        ? "canceled"
        : changesWhatCandidateSees(input.change) || input.change.people || linkChanged
          ? "rescheduled"
          : null;
  if (interviewerAction) {
    const recipients =
      input.action === "canceled"
        ? (input.previousPeople ?? people)
        : people;
    const concerned = [...people, ...(input.previousPeople ?? [])].map((p) => p.userId);
    const { team } = await decide(
      {
        workspaceId: input.workspaceId,
        // The person scheduling keeps their calendar entry.
        actorUserId: null,
        surface: "system",
        event: {
          kind: "team",
          type: "interview.invite",
          applicationId: row.applicationId,
          recipients: concerned,
          panel: concerned,
        },
      },
      database,
    );
    const allowed = new Set(team.map((member) => member.userId));
    for (const person of recipients) {
      const isNew =
        input.action === "updated" &&
        input.previousPeople !== undefined &&
        !input.previousPeople.some((p) => p.userId === person.userId);
      await queueInterviewerEmail({
        allowed,
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId,
        person,
        action: isNew ? "scheduled" : interviewerAction,
        interview: row,
        context,
        timeZone,
        panel: panelNames,
        database,
        resume: input.resume,
      });
    }
    if (input.action === "updated" && input.previousPeople) {
      const removed = input.previousPeople.filter(
        (p) => !people.some((now) => now.userId === p.userId),
      );
      for (const person of removed) {
        await queueInterviewerEmail({
          allowed,
          workspaceId: input.workspaceId,
          actorUserId: input.actorUserId,
          person,
          action: "canceled",
          interview: row,
          context,
          timeZone,
          panel: panelNames,
          database,
        });
      }
    }
  }

  result.warnings = [...new Set(warnings)];
  return result;
}
