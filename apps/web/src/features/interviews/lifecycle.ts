import "server-only";

import { and, eq, isNull, ne, sql } from "drizzle-orm";

import {
  activityEvents,
  applications,
  candidates,
  db,
  interviews,
  jobs,
  type Interview,
} from "@harly/db";

import { createLocalizedPortalNotification } from "@/features/portal/notify";
import type { PortalNotificationParams } from "@/features/portal/notification-copy";
import {
  persistDomainEvent,
  publishPersistedDomainEvents,
  type PersistedDomainEvent,
} from "@/server/events/emit";
import { runOfEffect } from "@/server/events/run-of";
import { emitWebhookEvent } from "@/server/webhooks/emit";
import { lockInterviewerSchedule } from "./booking-lock";
import {
  changesWhatCandidateSees,
  diffInterview,
  EVERYTHING_CHANGED,
  hasAnyChange,
  type InterviewChange,
} from "./change";
import { findWorkspaceMember } from "./core";
import {
  runInterviewEffects,
  type DeliveryResult,
  type MeetingProvider,
} from "./delivery";
import { resolveInterviewZone } from "./email-queue";
import { InterviewServiceError } from "./errors";
import {
  ensureFeedbackRequests,
  waiveFeedbackRequests,
} from "./feedback-requests";
import {
  loadInterviewPeople,
  replaceInterviewParticipants,
} from "./participants";
import { serializeInterview } from "./serialize";
import { deriveMeetLink } from "./shared";

/**
 * THE interviews service. The dashboard, REST, MCP, the AI assistant,
 * workflows and the Cal.com webhook all create, change and close interviews
 * here, so activity, portal notifications, domain events, webhooks, calendar
 * and video sync and emails behave the same whichever way a change arrives.
 *
 * Order of every change: validate, save (one transaction, with the activity
 * and domain event), then run the side effects. The database is the source of
 * truth; a provider failure is a warning and a retryable sync row, never a
 * rolled-back interview.
 */

type Database = typeof db;

export type InterviewSource = "manual" | "api" | "workflow" | "cal.com" | "self_booked";

export type InterviewContext = {
  workspaceId: string;
  /** Null for system actors such as the Cal.com webhook. */
  actorUserId: string | null;
  /** Where the change came from, recorded on the activity entry. */
  via: "dashboard" | "api" | "mcp" | "ai" | "workflow" | "cal.com" | "candidate" | "system";
  strict?: boolean;
  database?: Database;
};

export type CreateInterviewValues = {
  applicationId: string;
  candidateId: string;
  /** The lead. */
  interviewerId?: string | null;
  /** Additional interviewers on a panel; the lead is not repeated here. */
  panelIds?: readonly string[];
  title?: string | null;
  type: Interview["type"];
  mode: Interview["mode"];
  scheduledAt: Date;
  durationMins: number;
  location?: string | null;
  /** Internal. Never sent to the candidate. */
  notes?: string | null;
  /** Shown to the candidate in the invitation. */
  candidateMessage?: string | null;
  /** Time kept free around the interview. */
  bufferBeforeMins?: number | null;
  bufferAfterMins?: number | null;
};

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * A booking whose people are only decided inside the transaction, after the
 * locks. Nothing in these may use the shared connection: under load every one
 * of its connections can be waiting for the lock held here.
 */
export type SlotGuard = {
  /**
   * First thing in the transaction: lock what the booking depends on. Returns
   * the interview when this very booking was already made. Throws to refuse.
   * `heldRejection`: the application is rejected and the candidate has not been
   * told, so the booking must behave as for an active one.
   */
  claim(tx: Tx): Promise<{ existing: Interview | null; heldRejection: boolean }>;
  /** Everyone who could be chosen, locked together with manual scheduling. */
  lockUserIds: readonly string[];
  /** After the locks: check the time against fresh data and choose. Throws to refuse. */
  resolve(tx: Tx): Promise<{ interviewerId: string; panelIds: string[]; observerIds: string[] }>;
  /** Marks the booking done. The returned events are published after the commit. */
  commit(tx: Tx, interview: Interview): Promise<PersistedDomainEvent[]>;
  /** The zone the candidate picked the time in. */
  candidateTimeZone: string;
};

/** The same idea for closing: lock and check, then write what goes with it. */
export type CloseGuard = {
  claim(tx: Tx): Promise<{ existing: boolean }>;
  commit(tx: Tx, interview: Interview): Promise<PersistedDomainEvent[]>;
};

export type CreateInterviewOptions = {
  slotGuard?: SlotGuard;
  /** Something the new interview settles, in the same transaction. Either step may throw to refuse. */
  closing?: {
    claim(tx: Tx): Promise<void>;
    commit(tx: Tx, interview: Interview): Promise<PersistedDomainEvent[]>;
  };
  source?: InterviewSource;
  meetingProvider?: MeetingProvider;
  /** Default true. */
  notifyCandidate?: boolean;
  timeZone?: string | null;
  workflowEffectId?: string;
  calBookingUid?: string;
  /** A booking made on an external page may be created after the fact. */
  allowPast?: boolean;
  /**
   * The interview was booked on a page Harly does not run (Cal.com). That tool
   * already confirmed it to the candidate and owns the video link, so Harly
   * emails only the interviewers and creates no meeting of its own.
   */
  externalBooking?: boolean;
};

export type InterviewChangeResult = {
  interview: Interview;
  delivery: DeliveryResult;
  /** The candidate has another scheduled interview at an overlapping time. */
  candidateOverlap: boolean;
  /** False when a workflow retry found the interview already there. */
  applied: boolean;
};

const noDelivery = (interview: Interview): DeliveryResult => ({
  warnings: [],
  meetLink: interview.meetLink,
  linkChanged: false,
});

async function assertMember(
  workspaceId: string,
  userId: string,
  code: "not_a_member" | "interviewer_not_a_member",
  database: Database,
) {
  if (!(await findWorkspaceMember(workspaceId, userId, database))) {
    throw new InterviewServiceError(code);
  }
}

async function assertMembers(
  workspaceId: string,
  userIds: readonly string[],
  database: Database,
) {
  for (const id of new Set(userIds)) {
    await assertMember(workspaceId, id, "interviewer_not_a_member", database);
  }
}

function assertFuture(when: Date) {
  if (when.getTime() < Date.now()) throw new InterviewServiceError("time_in_past");
}

type Executor = Pick<typeof db, "select">;

/** True when the person has another scheduled interview overlapping `[when, when + durationMins]`. */
async function hasOverlap(
  executor: Executor,
  input: {
    workspaceId: string;
    when: Date;
    durationMins: number;
    excludeInterviewId?: string;
    interviewerId?: string;
    candidateId?: string;
  },
): Promise<boolean> {
  const [row] = await executor
    .select({ id: interviews.id })
    .from(interviews)
    .where(
      and(
        eq(interviews.workspaceId, input.workspaceId),
        eq(interviews.status, "scheduled"),
        input.interviewerId
          ? sql`(${interviews.interviewerId} = ${input.interviewerId} or exists (select 1 from interview_participants ip where ip.interview_id = ${interviews.id} and ip.user_id = ${input.interviewerId} and ip.role <> 'observer'))`
          : undefined,
        input.candidateId ? eq(interviews.candidateId, input.candidateId) : undefined,
        input.excludeInterviewId ? ne(interviews.id, input.excludeInterviewId) : undefined,
        sql`${interviews.scheduledAt} < ${new Date(input.when.getTime() + input.durationMins * 60_000).toISOString()}`,
        sql`${interviews.scheduledAt} + (${interviews.durationMins} * interval '1 minute') > ${input.when.toISOString()}`,
      ),
    )
    .limit(1);
  return Boolean(row);
}

async function assertNoInterviewerConflicts(
  executor: Executor,
  input: {
    workspaceId: string;
    interviewerIds: readonly string[];
    when: Date;
    durationMins: number;
    excludeInterviewId?: string;
  },
) {
  for (const interviewerId of new Set(input.interviewerIds)) {
    if (
      await hasOverlap(executor, {
        workspaceId: input.workspaceId,
        interviewerId,
        when: input.when,
        durationMins: input.durationMins,
        excludeInterviewId: input.excludeInterviewId,
      })
    ) {
      throw new InterviewServiceError("interviewer_conflict");
    }
  }
}

/** Stable order so two schedulers locking the same people never deadlock. */
async function lockInterviewers(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  workspaceId: string,
  interviewerIds: readonly string[],
) {
  for (const id of [...new Set(interviewerIds)].sort()) {
    await lockInterviewerSchedule(tx, workspaceId, id);
  }
}

/**
 * Params for the candidate's portal notification. The time is stored as an
 * instant plus the zone the candidate sees it in; the portal formats it in the
 * candidate's own language when they read it.
 */
async function portalWhen(input: {
  workspaceId: string;
  candidateId: string;
  when: Date;
  requestedTimeZone?: string | null;
  actorId: string | null;
}): Promise<PortalNotificationParams> {
  // Reads only: the candidate's zone needs no part of the transaction.
  const [candidate] = await db
    .select({ timezone: candidates.timezone })
    .from(candidates)
    .where(
      and(
        eq(candidates.id, input.candidateId),
        eq(candidates.workspaceId, input.workspaceId),
      ),
    )
    .limit(1);
  const zone = await resolveInterviewZone({
    workspaceId: input.workspaceId,
    kind: "interview.scheduled",
    requested: input.requestedTimeZone ?? null,
    candidateTimeZone: candidate?.timezone,
    actorId: input.actorId,
  });
  return { whenIso: input.when.toISOString(), ...(zone ? { timeZone: zone } : {}) };
}

/** Same rule everywhere: the stored link follows the location, except for provider-owned links. */
export function nextMeetLink(
  previous: Pick<Interview, "mode" | "location" | "meetLink">,
  next: Pick<Interview, "mode" | "location">,
): string | null {
  const explicit = deriveMeetLink(next.mode, next.location);
  if (explicit) return explicit;
  if (next.mode !== "video") return null;
  // A pasted link that was just removed must not linger.
  const previousExplicit = deriveMeetLink(previous.mode, previous.location);
  if (previousExplicit && previous.meetLink === previousExplicit) return null;
  return previous.meetLink;
}

async function loadScheduleContext(
  workspaceId: string,
  applicationId: string,
  candidateId: string,
  database: Executor,
  heldRejection = false,
) {
  const [application] = await database
    .select({
      id: applications.id,
      jobId: applications.jobId,
      status: applications.status,
    })
    .from(applications)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, applications.candidateId),
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      jobs,
      and(
        eq(jobs.id, applications.jobId),
        eq(jobs.workspaceId, workspaceId),
        isNull(jobs.deletedAt),
      ),
    )
    .where(
      and(
        eq(applications.id, applicationId),
        eq(applications.workspaceId, workspaceId),
        eq(applications.candidateId, candidateId),
      ),
    )
    .limit(1);
  if (!application) throw new InterviewServiceError("application_not_found");
  // A rejected, hired or withdrawn application has no interview left to hold.
  if (application.status !== "active" && !(heldRejection && application.status === "rejected")) {
    throw new InterviewServiceError("application_closed");
  }
  return application;
}

type PendingEvents = { events: PersistedDomainEvent[] };

export async function createInterview(
  ctx: InterviewContext,
  values: CreateInterviewValues,
  options: CreateInterviewOptions = {},
): Promise<InterviewChangeResult> {
  const database = ctx.database ?? db;
  const source = options.source ?? "manual";
  const guard = options.slotGuard;
  let interviewerId = values.interviewerId ?? null;
  let panelIds = [...new Set(values.panelIds ?? [])].filter((id) => id !== interviewerId);
  let observerIds: string[] = [];
  let interviewerIds = [...(interviewerId ? [interviewerId] : []), ...panelIds];

  if (ctx.actorUserId) {
    await assertMember(ctx.workspaceId, ctx.actorUserId, "not_a_member", database);
  }
  await assertMembers(ctx.workspaceId, interviewerIds, database);
  if (!options.allowPast) assertFuture(values.scheduledAt);

  const pending: PendingEvents = { events: [] };
  const { created, existing, candidateOverlap } = await database.transaction(async (tx) => {
    const claim = await guard?.claim(tx);
    await options.closing?.claim(tx);
    if (claim?.existing) {
      return { created: claim.existing, existing: true, candidateOverlap: false };
    }
    const application = await loadScheduleContext(
      ctx.workspaceId,
      values.applicationId,
      values.candidateId,
      tx,
      claim?.heldRejection,
    );

    if (options.workflowEffectId || options.calBookingUid) {
      const [existing] = await tx
        .select()
        .from(interviews)
        .where(
          and(
            eq(interviews.workspaceId, ctx.workspaceId),
            options.workflowEffectId
              ? eq(interviews.workflowEffectId, options.workflowEffectId)
              : eq(interviews.calBookingUid, options.calBookingUid!),
          ),
        )
        .limit(1);
      if (existing) return { created: existing, existing: true, candidateOverlap: false };
    }

    await lockInterviewers(tx, ctx.workspaceId, guard?.lockUserIds ?? interviewerIds);
    if (guard) {
      ({ interviewerId, panelIds, observerIds } = await guard.resolve(tx));
      interviewerIds = [interviewerId, ...panelIds];
    }
    await assertNoInterviewerConflicts(tx, {
      workspaceId: ctx.workspaceId,
      interviewerIds,
      when: values.scheduledAt,
      durationMins: values.durationMins,
    });
    const candidateOverlap = await hasOverlap(tx, {
      workspaceId: ctx.workspaceId,
      candidateId: values.candidateId,
      when: values.scheduledAt,
      durationMins: values.durationMins,
    });

    const [interview] = await tx
      .insert(interviews)
      .values({
        workspaceId: ctx.workspaceId,
        applicationId: application.id,
        jobId: application.jobId,
        candidateId: values.candidateId,
        interviewerId,
        title: values.title ?? null,
        type: values.type,
        mode: values.mode,
        status: "scheduled",
        scheduledAt: values.scheduledAt,
        durationMins: values.durationMins,
        location: values.location ?? null,
        meetLink: deriveMeetLink(values.mode, values.location),
        notes: values.notes ?? null,
        candidateMessage: values.candidateMessage ?? null,
        bufferBeforeMins: values.bufferBeforeMins ?? null,
        bufferAfterMins: values.bufferAfterMins ?? null,
        source: options.workflowEffectId ? "workflow" : source,
        workflowEffectId: options.workflowEffectId ?? null,
        calBookingUid: options.calBookingUid ?? null,
      })
      .returning();
    if (!interview) throw new Error("Interview could not be created.");

    await replaceInterviewParticipants(tx, {
      workspaceId: ctx.workspaceId,
      interviewId: interview.id,
      leadId: interviewerId,
      panelIds,
      observerIds,
    });

    await tx.insert(activityEvents).values({
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorUserId,
      entityType: "application",
      entityId: application.id,
      type: "interview.scheduled",
      metadata: {
        interviewId: interview.id,
        type: interview.type,
        mode: interview.mode,
        scheduledAt: interview.scheduledAt.toISOString(),
        via: ctx.via,
      },
    });
    await createLocalizedPortalNotification({
      database: tx,
      workspaceId: ctx.workspaceId,
      candidateId: values.candidateId,
      type: "interview_scheduled",
      params: guard
        ? { whenIso: interview.scheduledAt.toISOString(), timeZone: guard.candidateTimeZone }
        : await portalWhen({
            workspaceId: ctx.workspaceId,
            candidateId: values.candidateId,
            when: interview.scheduledAt,
            requestedTimeZone: options.timeZone,
            actorId: ctx.actorUserId,
          }),
      href: `/portal/applications/${application.id}`,
      metadata: { interviewId: interview.id, applicationId: application.id },
    });
    pending.events.push(
      await persistDomainEvent(tx, {
        name: "interview.scheduled",
        workspaceId: ctx.workspaceId,
        actorId: ctx.actorUserId ?? undefined,
        aggregateType: "interview",
        aggregateId: interview.id,
        payload: { interview: serializeInterview(interview, panelIds) },
      }),
    );
    if (guard) pending.events.push(...(await guard.commit(tx, interview)));
    if (options.closing) pending.events.push(...(await options.closing.commit(tx, interview)));
    return { created: interview, existing: false, candidateOverlap };
  });

  if (existing) {
    return { interview: created, delivery: noDelivery(created), candidateOverlap, applied: false };
  }
  await publishPersistedDomainEvents(pending.events, database);

  const delivery = await runInterviewEffects({
    workspaceId: ctx.workspaceId,
    actorUserId: ctx.actorUserId,
    interview: created,
    action: "scheduled",
    change: EVERYTHING_CHANGED,
    meetingProvider: options.meetingProvider,
    notifyCandidate: options.notifyCandidate ?? true,
    requestedTimeZone: options.timeZone,
    candidateTimeZone: guard?.candidateTimeZone,
    externalBooking: options.externalBooking,
    via: ctx.via,
    strict: ctx.strict,
    database,
  });
  const refreshed = await requireInterview(ctx.workspaceId, created.id, database);
  const event = pending.events[0]!;
  await emitWebhookEvent(
    ctx.workspaceId,
    "interview.scheduled",
    { interview: serializeInterview(refreshed, panelIds), eventId: event.eventId },
    {
      actorId: ctx.actorUserId ?? undefined,
      skipDomainEvent: true,
      eventId: event.eventId,
      database,
    },
  );
  return { interview: refreshed, delivery, candidateOverlap, applied: true };
}

export type UpdateInterviewValues = {
  type?: Interview["type"];
  mode?: Interview["mode"];
  title?: string | null;
  scheduledAt?: Date;
  durationMins?: number;
  location?: string | null;
  notes?: string | null;
  candidateMessage?: string | null;
  interviewerId?: string | null;
  panelIds?: readonly string[];
};

export type UpdateInterviewOptions = {
  meetingProvider?: MeetingProvider;
  /** Default true. */
  notifyCandidate?: boolean;
  timeZone?: string | null;
  workflowEffectId?: string;
  /** See `CreateInterviewOptions.externalBooking`. */
  externalBooking?: boolean;
  /** A reschedule on Cal.com gives the booking a new uid. */
  calBookingUid?: string;
  /**
   * The candidate moving their own booking: the time and the people are checked
   * and chosen after the locks, and `values.scheduledAt` is the only value used.
   */
  slotGuard?: SlotGuard;
  /** Added to the activity entry. */
  activity?: Record<string, unknown>;
};

export async function requireInterview(
  workspaceId: string,
  interviewId: string,
  database: Database = db,
): Promise<Interview> {
  const [row] = await database
    .select()
    .from(interviews)
    .where(
      and(eq(interviews.workspaceId, workspaceId), eq(interviews.id, interviewId)),
    )
    .limit(1);
  if (!row) throw new InterviewServiceError("not_found");
  return row;
}

async function assertApplicationActive(
  workspaceId: string,
  applicationId: string,
  database: Database,
) {
  const [application] = await database
    .select({ status: applications.status })
    .from(applications)
    .where(and(eq(applications.workspaceId, workspaceId), eq(applications.id, applicationId)))
    .limit(1);
  if (application?.status !== "active") throw new InterviewServiceError("application_closed");
}

async function activeCandidateAndJob(
  workspaceId: string,
  row: Interview,
  database: Database,
) {
  const [ok] = await database
    .select({ id: candidates.id })
    .from(candidates)
    .innerJoin(
      jobs,
      and(
        eq(jobs.id, row.jobId),
        eq(jobs.workspaceId, workspaceId),
        isNull(jobs.deletedAt),
      ),
    )
    .where(
      and(
        eq(candidates.id, row.candidateId),
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .limit(1);
  if (!ok) throw new InterviewServiceError("candidate_inactive");
}

/**
 * Edit an interview. Only what really changed reaches the providers and the
 * candidate: saving a form with the same time, mode, place and people touches
 * neither the Zoom/Teams meeting nor the candidate's inbox. The edit is
 * saved first; calendar and video sync run after it.
 */
export async function updateInterview(
  ctx: InterviewContext,
  interviewId: string,
  values: UpdateInterviewValues,
  options: UpdateInterviewOptions = {},
): Promise<InterviewChangeResult & { change: InterviewChange }> {
  const database = ctx.database ?? db;
  const guard = options.slotGuard;
  if (ctx.actorUserId) {
    await assertMember(ctx.workspaceId, ctx.actorUserId, "not_a_member", database);
  }
  const current = await requireInterview(ctx.workspaceId, interviewId, database);
  const unchanged = (row: Interview) => ({
    interview: row,
    delivery: noDelivery(row),
    candidateOverlap: false,
    applied: false,
    change: diffInterview({ ...row, panelIds: [] }, { ...row, panelIds: [] }),
  });

  if (options.workflowEffectId && current.workflowEffectId === options.workflowEffectId) {
    return unchanged(current);
  }
  if (current.status !== "scheduled") throw new InterviewServiceError("not_scheduled");
  await activeCandidateAndJob(ctx.workspaceId, current, database);
  // An interview can outlive the decision while a rejection email waits. Moving
  // it would email the candidate, or bring it forward past its cancellation. A
  // booking already moved in Cal.com is only recorded. The candidate's own move
  // goes by the candidate's rule, which the guard applies.
  if (!options.externalBooking && !guard) {
    await assertApplicationActive(ctx.workspaceId, current.applicationId, database);
  }

  const previousPeople = await loadInterviewPeople({
    workspaceId: ctx.workspaceId,
    interviewId,
    database,
  });
  const previousPanelIds = previousPeople
    .filter((p) => p.role !== "lead")
    .map((p) => p.userId);
  const previousObserverIds = previousPeople
    .filter((p) => p.role === "observer")
    .map((p) => p.userId);

  // `panel` lists everyone beside the lead, observers included: whoever was an
  // observer and is still listed stays one.
  const plan = (leadId: string | null, panel: readonly string[], observers = previousObserverIds) => {
    const panelIds = [...new Set(panel)].filter((id) => id !== leadId);
    const next = {
      ...current,
      type: values.type ?? current.type,
      mode: values.mode ?? current.mode,
      title: values.title === undefined ? current.title : values.title,
      scheduledAt: values.scheduledAt ?? current.scheduledAt,
      durationMins: values.durationMins ?? current.durationMins,
      location: values.location === undefined ? current.location : values.location,
      notes: values.notes === undefined ? current.notes : values.notes,
      candidateMessage:
        values.candidateMessage === undefined ? current.candidateMessage : values.candidateMessage,
      interviewerId: leadId,
    };
    const change = diffInterview(
      { ...current, panelIds: previousPanelIds },
      { ...next, panelIds },
    );
    return {
      next,
      change,
      panelIds,
      observerIds: observers.filter((id) => panelIds.includes(id)),
      everyone: [...(leadId ? [leadId] : []), ...panelIds],
      /** Those whose time the interview takes. */
      attending: [...(leadId ? [leadId] : []), ...panelIds.filter((id) => !observers.includes(id))],
    };
  };
  let planned = plan(
    values.interviewerId === undefined ? current.interviewerId : values.interviewerId,
    values.panelIds === undefined ? previousPanelIds : values.panelIds,
  );
  if (!guard) {
    if (!hasAnyChange(planned.change)) return { ...unchanged(current), change: planned.change };
    // Only a move needs a future time; other edits to a past interview are fine.
    if (planned.change.time) assertFuture(planned.next.scheduledAt);
    if (planned.change.people) await assertMembers(ctx.workspaceId, planned.everyone, database);
  }

  const pending: PendingEvents = { events: [] };
  const updated = await database.transaction(async (tx) => {
    const claim = await guard?.claim(tx);
    if (claim?.existing) return null;
    await lockInterviewers(tx, ctx.workspaceId, guard?.lockUserIds ?? planned.attending);
    if (guard) {
      const chosen = await guard.resolve(tx);
      planned = plan(chosen.interviewerId, [...chosen.panelIds, ...chosen.observerIds], chosen.observerIds);
      assertFuture(planned.next.scheduledAt);
    }
    const { next, change, panelIds, observerIds, attending } = planned;
    const candidateVisible = changesWhatCandidateSees(change);
    if (change.time || change.people) {
      await assertNoInterviewerConflicts(tx, {
        workspaceId: ctx.workspaceId,
        interviewerIds: attending,
        when: next.scheduledAt,
        durationMins: next.durationMins,
        excludeInterviewId: interviewId,
      });
    }
    // Everything below is written from `current`: somebody else's change since it
    // was read (the candidate moving it, a colleague) must not be undone.
    const [locked] = await tx
      .select()
      .from(interviews)
      .where(and(eq(interviews.id, interviewId), eq(interviews.workspaceId, ctx.workspaceId)))
      .for("update");
    if (!locked || hasAnyChange(diffInterview({ ...current, panelIds: [] }, { ...locked, panelIds: [] }))) {
      throw new InterviewServiceError("stale");
    }
    const meetLink =
      change.mode || change.location ? nextMeetLink(current, next) : locked.meetLink;
    const [row] = await tx
      .update(interviews)
      .set({
        type: next.type,
        mode: next.mode,
        title: next.title,
        scheduledAt: next.scheduledAt,
        durationMins: next.durationMins,
        location: next.location,
        notes: next.notes,
        candidateMessage: next.candidateMessage,
        interviewerId: next.interviewerId,
        meetLink,
        // A moved interview gets a fresh reminder and a fresh confirmation.
        ...(change.time ? { reminderSentAt: null, candidateConfirmedAt: null, rescheduleRequestedAt: null } : {}),
        ...(options.workflowEffectId ? { workflowEffectId: options.workflowEffectId } : {}),
        ...(options.calBookingUid ? { calBookingUid: options.calBookingUid } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(interviews.id, interviewId),
          eq(interviews.workspaceId, ctx.workspaceId),
          eq(interviews.status, "scheduled"),
        ),
      )
      .returning();
    if (!row) throw new InterviewServiceError("stale");

    if (change.people) {
      await replaceInterviewParticipants(tx, {
        workspaceId: ctx.workspaceId,
        interviewId,
        leadId: next.interviewerId,
        panelIds: panelIds.filter((id) => !observerIds.includes(id)),
        observerIds,
      });
    }
    await tx.insert(activityEvents).values({
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorUserId,
      entityType: "application",
      entityId: row.applicationId,
      type: candidateVisible ? "interview.rescheduled" : "interview.updated",
      metadata: {
        interviewId,
        via: ctx.via,
        changed: Object.entries(change).filter(([, v]) => v).map(([k]) => k),
        ...(change.time
          ? { from: current.scheduledAt.toISOString(), to: row.scheduledAt.toISOString() }
          : {}),
        ...options.activity,
      },
    });
    if (candidateVisible) {
      await createLocalizedPortalNotification({
        database: tx,
        workspaceId: ctx.workspaceId,
        candidateId: row.candidateId,
        type: "interview_rescheduled",
        params: guard
          ? { whenIso: row.scheduledAt.toISOString(), timeZone: guard.candidateTimeZone }
          : await portalWhen({
              workspaceId: ctx.workspaceId,
              candidateId: row.candidateId,
              when: row.scheduledAt,
              requestedTimeZone: options.timeZone,
              actorId: ctx.actorUserId,
            }),
        href: `/portal/applications/${row.applicationId}`,
        metadata: { interviewId, applicationId: row.applicationId },
      });
      pending.events.push(
        await persistDomainEvent(tx, {
          automationParentRunId: await runOfEffect(ctx.workspaceId, options.workflowEffectId, tx),
          name: "interview.rescheduled",
          workspaceId: ctx.workspaceId,
          actorId: ctx.actorUserId ?? undefined,
          aggregateType: "interview",
          aggregateId: interviewId,
          payload: { interview: serializeInterview(row, panelIds) },
        }),
      );
    }
    if (guard) pending.events.push(...(await guard.commit(tx, row)));
    return row;
  });
  // A guard found the move already made.
  if (!updated) return unchanged(await requireInterview(ctx.workspaceId, interviewId, database));
  const { change, panelIds } = planned;
  await publishPersistedDomainEvents(pending.events, database);

  const delivery = await runInterviewEffects({
    workspaceId: ctx.workspaceId,
    actorUserId: ctx.actorUserId,
    interview: updated,
    previous: current,
    previousPeople,
    action: "updated",
    change,
    meetingProvider: options.meetingProvider,
    notifyCandidate: options.notifyCandidate ?? true,
    requestedTimeZone: options.timeZone,
    externalBooking: options.externalBooking,
    via: ctx.via,
    strict: ctx.strict,
    database,
  });
  const refreshed = await requireInterview(ctx.workspaceId, interviewId, database);
  const event = pending.events[0];
  if (event) {
    await emitWebhookEvent(
      ctx.workspaceId,
      "interview.rescheduled",
      { interview: serializeInterview(refreshed, panelIds), eventId: event.eventId },
      {
        actorId: ctx.actorUserId ?? undefined,
        skipDomainEvent: true,
        eventId: event.eventId,
        parentRunId: event.automationParentRunId,
        database,
      },
    );
  }
  return { interview: refreshed, delivery, candidateOverlap: false, applied: true, change };
}

export type CloseStatus = "completed" | "canceled" | "no_show";

/**
 * Close an interview: it happened (`completed`), was called off (`canceled`)
 * or the candidate did not come (`no_show`). Completing creates the
 * interviewers' feedback requests; canceling cancels the provider meetings
 * and tells the candidate.
 */
export async function closeInterview(
  ctx: InterviewContext,
  interviewId: string,
  status: CloseStatus,
  options: {
    notifyCandidate?: boolean;
    workflowEffectId?: string;
    /** See `CreateInterviewOptions.externalBooking`. */
    externalBooking?: boolean;
    /** The candidate cancelling their own booking. */
    guard?: CloseGuard;
    /** Added to the activity entry. */
    activity?: Record<string, unknown>;
  } = {},
): Promise<InterviewChangeResult> {
  const database = ctx.database ?? db;
  if (ctx.actorUserId) {
    await assertMember(ctx.workspaceId, ctx.actorUserId, "not_a_member", database);
  }
  const current = await requireInterview(ctx.workspaceId, interviewId, database);
  if (options.workflowEffectId && current.workflowEffectId === options.workflowEffectId) {
    return { interview: current, delivery: noDelivery(current), candidateOverlap: false, applied: false };
  }
  if (current.status === status) {
    return { interview: current, delivery: noDelivery(current), candidateOverlap: false, applied: false };
  }
  if (current.status !== "scheduled") throw new InterviewServiceError("not_scheduled");

  const previousPeople = await loadInterviewPeople({
    workspaceId: ctx.workspaceId,
    interviewId,
    database,
  });
  const panelIds = previousPeople.filter((p) => p.role !== "lead").map((p) => p.userId);

  const pending: PendingEvents = { events: [] };
  const eventName =
    status === "completed"
      ? "interview.completed"
      : status === "canceled"
        ? "interview.canceled"
        : "interview.no_show";
  const closed = await database.transaction(async (tx) => {
    // Taken before the interview row, so the guard fixes the lock order.
    const claim = await options.guard?.claim(tx);
    if (claim?.existing) return null;
    const [row] = await tx
      .update(interviews)
      .set({
        status,
        ...(options.workflowEffectId ? { workflowEffectId: options.workflowEffectId } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(interviews.id, interviewId),
          eq(interviews.workspaceId, ctx.workspaceId),
          eq(interviews.status, "scheduled"),
        ),
      )
      .returning();
    if (!row) throw new InterviewServiceError("stale");

    await tx.insert(activityEvents).values({
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorUserId,
      entityType: "application",
      entityId: row.applicationId,
      type: eventName,
      metadata: {
        interviewId,
        via: ctx.via,
        ...(status === "canceled" ? { from: row.scheduledAt.toISOString() } : {}),
        ...options.activity,
      },
    });
    if (status === "canceled") {
      await createLocalizedPortalNotification({
        database: tx,
        workspaceId: ctx.workspaceId,
        candidateId: row.candidateId,
        type: "interview_canceled",
        href: `/portal/applications/${row.applicationId}`,
        metadata: { interviewId, applicationId: row.applicationId },
      });
    }
    if (status === "completed") {
      await ensureFeedbackRequests(tx, {
        workspaceId: ctx.workspaceId,
        interview: row,
      });
    } else {
      await waiveFeedbackRequests(tx, { workspaceId: ctx.workspaceId, interviewId });
    }
    pending.events.push(
      await persistDomainEvent(tx, {
        automationParentRunId: await runOfEffect(ctx.workspaceId, options.workflowEffectId, tx),
        name: eventName,
        workspaceId: ctx.workspaceId,
        actorId: ctx.actorUserId ?? undefined,
        aggregateType: "interview",
        aggregateId: interviewId,
        payload: { interview: serializeInterview(row, panelIds) },
      }),
    );
    if (options.guard) pending.events.push(...(await options.guard.commit(tx, row)));
    return row;
  });
  if (!closed) {
    const row = await requireInterview(ctx.workspaceId, interviewId, database);
    return { interview: row, delivery: noDelivery(row), candidateOverlap: false, applied: false };
  }
  await publishPersistedDomainEvents(pending.events, database);

  const delivery =
    status === "canceled"
      ? await runInterviewEffects({
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.actorUserId,
          interview: closed,
          // The committed row: it names the meetings as they are now.
          previous: closed,
          previousPeople,
          action: "canceled",
          change: EVERYTHING_CHANGED,
          notifyCandidate: options.notifyCandidate ?? true,
          externalBooking: options.externalBooking,
          via: ctx.via,
          strict: ctx.strict,
          database,
        })
      : noDelivery(closed);
  const refreshed = await requireInterview(ctx.workspaceId, interviewId, database);
  const event = pending.events[0]!;
  await emitWebhookEvent(
    ctx.workspaceId,
    eventName,
    { interview: serializeInterview(refreshed, panelIds), eventId: event.eventId },
    {
      actorId: ctx.actorUserId ?? undefined,
      skipDomainEvent: true,
      eventId: event.eventId,
      parentRunId: event.automationParentRunId,
      database,
    },
  );
  return { interview: refreshed, delivery, candidateOverlap: false, applied: true };
}
