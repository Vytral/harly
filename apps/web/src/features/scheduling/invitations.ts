import "server-only";

import { and, desc, eq, inArray, isNull, lte, sql, gt, isNotNull, ne } from "drizzle-orm";

import {
  applicationStageHistory,
  applications,
  candidates,
  db,
  interviewHolds,
  interviewInvitations,
  interviews,
  interviewTemplates,
  jobs,
  member,
  organization,
  user,
  type InterviewInvitation,
  type TimeSlot,
} from "@harly/db";

import { pendingRejectionNotices } from "@/features/portal/rejection-visibility";
import { jobInScopeSql, type ActorAccess } from "@/features/workspaces/actor-access";
import { logAuditEvent } from "@/lib/audit-log";
import { isUuid } from "@/lib/is-uuid";
import {
  persistDomainEvent,
  type PersistedDomainEvent, publishPersistedDomainEvents } from "@/server/events/emit";

import { authorizeScheduling, checkedRules, SchedulingError, type SchedulingContext } from "./access";
import { invitationEventPayload } from "./events";
import { holdOfferedSlots, releaseHolds, SlotTakenError } from "./holds";
import { queueInvitationEmail } from "./invitation-email";
import type { InvitationStaffState, InvitationView, SlotPreview } from "./invitation-shared";
import { refreshExternalCalendars } from "./availability";
import { isOffered, panelOf, slotInputFor } from "./listing";
import { bookingRulesSchema, bookingWindow, type BookingRules } from "./rules";
import { computeSlots, explainAvailability } from "./slots";
import { invitationUrl } from "./token";

/**
 * Invitations to book, as the team manages them. Every function checks
 * `interviews:manage` and the member's job scope itself.
 */

const DAY_MS = 86_400_000;
const PREVIEW_SLOTS = 40;
const MAX_OFFERED = 10;
const LIST_LIMIT = 200;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function applicationFor(actor: ActorAccess, applicationId: string) {
  const [row] = isUuid(applicationId)
    ? await db
        .select({
          id: applications.id,
          status: applications.status,
          jobId: applications.jobId,
          candidateId: applications.candidateId,
          jobTitle: jobs.title,
          jobStatus: jobs.status,
          companyName: organization.name,
          firstName: candidates.firstName,
          lastName: candidates.lastName,
          email: candidates.email,
          anonymizedAt: candidates.anonymizedAt,
          timeZone: candidates.timezone,
        })
        .from(applications)
        .innerJoin(candidates, and(eq(candidates.id, applications.candidateId), isNull(candidates.deletedAt)))
        .innerJoin(jobs, eq(jobs.id, applications.jobId))
        .innerJoin(organization, eq(organization.id, applications.workspaceId))
        .where(
          and(
            eq(applications.workspaceId, actor.workspaceId),
            eq(applications.id, applicationId),
            jobInScopeSql(actor, applications.jobId),
          ),
        )
    : [];
  if (!row) throw new SchedulingError("not_found");
  return row;
}

function requireBookable(application: Awaited<ReturnType<typeof applicationFor>>) {
  if (application.status !== "active" || application.jobStatus === "closed" || application.anonymizedAt) {
    throw new SchedulingError("application_closed");
  }
}

async function invitationFor(actor: ActorAccess, invitationId: string) {
  const [row] = isUuid(invitationId)
    ? await db
        .select()
        .from(interviewInvitations)
        .where(
          and(
            eq(interviewInvitations.workspaceId, actor.workspaceId),
            eq(interviewInvitations.id, invitationId),
            jobInScopeSql(actor, interviewInvitations.jobId),
          ),
        )
    : [];
  if (!row) throw new SchedulingError("not_found");
  return row;
}

function checkedOffer(offered: TimeSlot[] | null | undefined, rules: BookingRules): TimeSlot[] | null {
  if (!offered?.length) return null;
  if (offered.length > MAX_OFFERED) throw new SchedulingError("invalid");
  return offered.map((slot) => {
    const start = Date.parse(slot.start);
    if (Number.isNaN(start)) throw new SchedulingError("invalid");
    return {
      start: new Date(start).toISOString(),
      end: new Date(start + rules.durationMins * 60_000).toISOString(),
    };
  });
}

/** A transaction that may refuse because a time to hold was taken meanwhile. */
/** Holding times checks them inside a transaction: read the calendars first. */
const refreshForHolds = (workspaceId: string, rules: BookingRules) =>
  refreshExternalCalendars({ workspaceId, userIds: panelOf(rules), window: bookingWindow(rules, new Date()) });

async function holding<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await db.transaction(work);
  } catch (error) {
    if (error instanceof SlotTakenError) throw new SchedulingError("slot_taken");
    throw error;
  }
}

/** One writer at a time for an application's invitations. */
export async function lockApplication(tx: Tx, applicationId: string) {
  const key = `interview-invitation:${applicationId}`;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

const sameTemplate = (templateId: string | null) =>
  templateId
    ? eq(interviewInvitations.templateId, templateId)
    : isNull(interviewInvitations.templateId);

async function openFor(tx: Tx, applicationId: string, templateId: string | null) {
  // A lapsed link must not block a new one (and the unique index would).
  const lapsed = await tx
    .update(interviewInvitations)
    .set({ status: "expired" })
    .where(
      and(
        eq(interviewInvitations.applicationId, applicationId),
        eq(interviewInvitations.status, "open"),
        lte(interviewInvitations.expiresAt, new Date()),
      ),
    )
    .returning({ id: interviewInvitations.id, workspaceId: interviewInvitations.workspaceId });
  for (const row of lapsed) await releaseHolds(tx, row.workspaceId, row.id);
  const [open] = await tx
    .select()
    .from(interviewInvitations)
    .where(
      and(
        eq(interviewInvitations.applicationId, applicationId),
        eq(interviewInvitations.status, "open"),
        sameTemplate(templateId),
      ),
    );
  return open ?? null;
}

async function email(invitation: InterviewInvitation, actorId: string, occurrence: string) {
  const [row] = await db
    .select({
      email: candidates.email,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      jobTitle: jobs.title,
      companyName: organization.name,
    })
    .from(candidates)
    .innerJoin(jobs, eq(jobs.id, invitation.jobId))
    .innerJoin(organization, eq(organization.id, invitation.workspaceId))
    .where(eq(candidates.id, invitation.candidateId));
  if (!row) return false;
  return queueInvitationEmail({
    invitation,
    candidate: row,
    companyName: row.companyName,
    jobTitle: row.jobTitle,
    actorId,
    occurrence,
  });
}

const stillToBook = (state: InvitationStaffState) =>
  state === "waiting" || state === "times_requested" || state === "on_hold" || state === "expired" || state === "closed";

async function views(actor: ActorAccess, rows: InterviewInvitation[]): Promise<InvitationView[]> {
  if (rows.length === 0) return [];
  const context = await db
    .select({
      id: interviewInvitations.id,
      applicationStatus: applications.status,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      jobTitle: jobs.title,
      jobStatus: jobs.status,
      startsAt: interviews.scheduledAt,
      interviewStatus: interviews.status,
    })
    .from(interviewInvitations)
    .innerJoin(applications, eq(applications.id, interviewInvitations.applicationId))
    .innerJoin(candidates, eq(candidates.id, interviewInvitations.candidateId))
    .innerJoin(jobs, eq(jobs.id, interviewInvitations.jobId))
    .leftJoin(interviews, eq(interviews.id, interviewInvitations.interviewId))
    .where(inArray(interviewInvitations.id, rows.map((row) => row.id)));
  const byId = new Map(context.map((row) => [row.id, row]));
  const held = await pendingRejectionNotices(
    actor.workspaceId,
    rows
      .filter((row) => byId.get(row.id)?.applicationStatus === "rejected")
      .map((row) => row.applicationId),
  );
  const now = new Date();
  const holding = new Set(
    (
      await db
        .selectDistinct({ id: interviewHolds.invitationId })
        .from(interviewHolds)
        .where(
          and(
            eq(interviewHolds.workspaceId, actor.workspaceId),
            inArray(interviewHolds.invitationId, rows.map((row) => row.id)),
          ),
        )
    ).map((row) => row.id),
  );
  const gone = await unavailablePeople(actor.workspaceId, rows);
  const moved = new Set(
    (
      await db
        .selectDistinct({ id: interviewInvitations.id })
        .from(interviewInvitations)
        .innerJoin(
          applicationStageHistory,
          and(
            eq(applicationStageHistory.workspaceId, interviewInvitations.workspaceId),
            eq(applicationStageHistory.applicationId, interviewInvitations.applicationId),
            gt(applicationStageHistory.createdAt, interviewInvitations.createdAt),
            // Entering the pipeline and reordering inside a stage are not moves.
            isNotNull(applicationStageHistory.fromStageId),
            ne(applicationStageHistory.fromStageId, applicationStageHistory.toStageId),
          ),
        )
        .where(inArray(interviewInvitations.id, rows.map((row) => row.id)))
    ).map((row) => row.id),
  );
  return rows.flatMap((row) => {
    const found = byId.get(row.id);
    const rules = bookingRulesSchema.safeParse(row.rules);
    if (!found || !rules.success) return [];
    let state: InvitationStaffState;
    if (row.status === "booked") state = row.closeReason === "manual" ? "canceled" : "booked";
    else if (row.status === "revoked") {
      state = row.closeReason === "booked_manually" ? "booked_by_team" : "revoked";
    }
    else if (held.has(row.applicationId)) state = "on_hold";
    else if (found.applicationStatus !== "active" || found.jobStatus === "closed") state = "closed";
    else if (row.status === "expired" || row.expiresAt <= now) state = "expired";
    else state = row.noteAt ? "times_requested" : "waiting";
    const live = state === "waiting" || state === "times_requested" || state === "on_hold" || state === "booked";
    return [
      {
        id: row.id,
        applicationId: row.applicationId,
        candidateId: row.candidateId,
        candidateName: `${found.firstName} ${found.lastName}`.trim(),
        jobTitle: found.jobTitle,
        templateId: row.templateId,
        state,
        rules: rules.data,
        rescheduleCount: row.rescheduleCount,
        sentAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        startsAt:
          state === "booked" && found.interviewStatus !== "canceled"
            ? (found.startsAt?.toISOString() ?? null)
            : null,
        note: row.candidateNote,
        offeredSlots: row.offeredSlots?.map((slot) => slot.start) ?? null,
        holdsTimes: live && holding.has(row.id),
        unavailablePeople: live && state !== "booked" ? (gone.get(row.id) ?? []) : [],
        // Only while there is something to do about it.
        movedSinceInvited: stillToBook(state) && moved.has(row.id),
        jobClosed: stillToBook(state) && found.jobStatus === "closed",
        bookingUrl: live ? invitationUrl(row.id, row.tokenVersion) : null,
      },
    ];
  });
}

/** Per invitation, the names of its interviewers who are no longer active members. */
async function unavailablePeople(workspaceId: string, rows: InterviewInvitation[]) {
  const panels = rows.map((row) => {
    const rules = bookingRulesSchema.safeParse(row.rules);
    return [row.id, rules.success ? panelOf(rules.data) : []] as const;
  });
  const everyone = [...new Set(panels.flatMap(([, ids]) => ids))];
  if (everyone.length === 0) return new Map<string, string[]>();
  const found = await db
    .select({ id: user.id, name: user.name, status: member.status })
    .from(user)
    .leftJoin(member, and(eq(member.userId, user.id), eq(member.organizationId, workspaceId)))
    .where(inArray(user.id, everyone));
  const away = new Map(found.filter((row) => row.status !== "active").map((row) => [row.id, row.name]));
  return new Map(panels.map(([id, ids]) => [id, ids.flatMap((userId) => away.get(userId) ?? [])]));
}

async function viewOf(actor: ActorAccess, invitationId: string): Promise<InvitationView> {
  const [view] = await views(actor, [await invitationFor(actor, invitationId)]);
  return view!;
}

async function announce(
  tx: Tx,
  name: "interview_invitation.created" | "interview_invitation.revoked",
  row: InterviewInvitation,
  actorId: string,
  automationParentRunId?: string,
): Promise<PersistedDomainEvent> {
  return persistDomainEvent(tx, {
    automationParentRunId,
    name,
    workspaceId: row.workspaceId,
    actorId,
    aggregateType: "interview_invitation",
    aggregateId: row.id,
    payload:
      name === "interview_invitation.revoked"
        ? { ...invitationEventPayload(row), reason: "staff_revoked" }
        : invitationEventPayload(row),
  });
}

const audit = (ctx: SchedulingContext, action: string, id: string) =>
  logAuditEvent({
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorUserId,
    action,
    resourceType: "interview_invitation",
    resourceId: id,
    severity: "info",
  });

export type CreateInvitationInput = {
  applicationId: string;
  templateId?: string | null;
  /** Full booking rules; with a template and none given, its rules. */
  rules?: unknown;
  offeredSlots?: TimeSlot[] | null;
  /** Reserve the offered times until the invitation is booked, changed, revoked or expires. */
  holdSlots?: boolean;
  /** Default true. False: the team copies the link. */
  sendEmail?: boolean;
};

/**
 * What only server code may say about an invitation, such as the automation
 * step. It is a separate argument so that no request body can carry it.
 */
export type InvitationOrigin = {
  /**
   * An id the caller derives from one occurrence. Repeating it returns that
   * invitation, whatever happened to it since, and completes its email.
   */
  id?: string;
  /** The automation run that invites, so what follows cannot start it again. */
  automationRunId?: string;
};

/**
 * Invite the candidate of an application to book. Repeating it returns the
 * invitation that is already open instead of making a second one.
 */
export async function createInvitation(
  ctx: SchedulingContext,
  input: CreateInvitationInput,
  origin: InvitationOrigin = {},
): Promise<{ invitation: InvitationView; created: boolean; emailSent: boolean | null }> {
  const actor = await authorizeScheduling(ctx);
  const application = await applicationFor(actor, input.applicationId);
  const [repeated] = origin.id
    ? await db
        .select()
        .from(interviewInvitations)
        .where(
          and(
            eq(interviewInvitations.workspaceId, ctx.workspaceId),
            eq(interviewInvitations.applicationId, application.id),
            eq(interviewInvitations.id, origin.id),
          ),
        )
    : [];
  if (repeated) {
    // The first attempt may have stopped before the email was queued.
    const emailSent =
      (input.sendEmail ?? true) && repeated.status === "open" && application.status === "active"
        ? await email(repeated, ctx.actorUserId, "sent")
        : null;
    return { invitation: await viewOf(actor, repeated.id), created: false, emailSent };
  }
  requireBookable(application);

  const templateId = input.templateId ?? null;
  let source = input.rules;
  if (templateId) {
    const [template] = isUuid(templateId)
      ? await db
          .select()
          .from(interviewTemplates)
          .where(
            and(
              eq(interviewTemplates.workspaceId, ctx.workspaceId),
              eq(interviewTemplates.id, templateId),
              isNull(interviewTemplates.archivedAt),
            ),
          )
      : [];
    if (!template) throw new SchedulingError("not_found");
    source ??= template.rules;
  }
  const rules = await checkedRules(ctx.workspaceId, source);
  const offeredSlots = checkedOffer(input.offeredSlots, rules);
  if (input.holdSlots && offeredSlots) await refreshForHolds(ctx.workspaceId, rules);

  const { row, event } = await holding(async (tx) => {
    await lockApplication(tx, application.id);
    const open = await openFor(tx, application.id, templateId);
    if (open) return { row: open, event: null };
    const [row] = await tx
      .insert(interviewInvitations)
      .values({
        ...(origin.id ? { id: origin.id } : {}),
        workspaceId: ctx.workspaceId,
        applicationId: application.id,
        candidateId: application.candidateId,
        jobId: application.jobId,
        templateId,
        rules,
        offeredSlots,
        expiresAt: new Date(Date.now() + rules.expiryDays * DAY_MS),
        createdById: ctx.actorUserId,
      })
      .returning();
    if (input.holdSlots && offeredSlots) await holdOfferedSlots(tx, row!, rules, offeredSlots);
    return { row: row!, event: await announce(tx, "interview_invitation.created", row!, ctx.actorUserId, origin.automationRunId) };
  });

  let emailSent: boolean | null = null;
  if (event) {
    await publishPersistedDomainEvents([event]);
    await audit(ctx, "interview_invitation.created", row.id);
    if (input.sendEmail ?? true) emailSent = await email(row, ctx.actorUserId, "sent");
  }
  return { invitation: await viewOf(actor, row.id), created: Boolean(event), emailSent };
}

/**
 * Change who, how long, the window or the expiry. The link stays the same; an
 * expired invitation opens again.
 */
export async function updateInvitation(
  ctx: SchedulingContext,
  invitationId: string,
  input: { rules: unknown; offeredSlots?: TimeSlot[] | null; holdSlots?: boolean; sendEmail?: boolean },
): Promise<{ invitation: InvitationView; emailSent: boolean | null }> {
  const actor = await authorizeScheduling(ctx);
  const current = await invitationFor(actor, invitationId);
  requireBookable(await applicationFor(actor, current.applicationId));
  const rules = await checkedRules(ctx.workspaceId, input.rules);
  const offeredSlots = checkedOffer(input.offeredSlots, rules);
  if (input.holdSlots && offeredSlots) await refreshForHolds(ctx.workspaceId, rules);

  const row = await holding(async (tx) => {
    await lockApplication(tx, current.applicationId);
    const [locked] = await tx
      .select()
      .from(interviewInvitations)
      .where(eq(interviewInvitations.id, current.id))
      .for("update");
    if (!locked || (locked.status !== "open" && locked.status !== "expired")) {
      throw new SchedulingError("not_open");
    }
    const other = await openFor(tx, current.applicationId, locked.templateId);
    if (other && other.id !== locked.id) throw new SchedulingError("already_open");
    await releaseHolds(tx, locked.workspaceId, locked.id);
    const [updated] = await tx
      .update(interviewInvitations)
      .set({
        rules,
        offeredSlots,
        status: "open",
        expiresAt: new Date(Date.now() + rules.expiryDays * DAY_MS),
        // The reminders count from this new window.
        reminderCount: 0,
        lastRemindedAt: null,
        // The team has acted on what the candidate wrote.
        noteAt: null,
        updatedAt: new Date(),
      })
      .where(eq(interviewInvitations.id, locked.id))
      .returning();
    if (input.holdSlots && offeredSlots) await holdOfferedSlots(tx, updated!, rules, offeredSlots);
    return updated!;
  });

  await audit(ctx, "interview_invitation.updated", row.id);
  const emailSent = input.sendEmail
    ? await email(row, ctx.actorUserId, `changed:${row.updatedAt.getTime()}`)
    : null;
  return { invitation: await viewOf(actor, row.id), emailSent };
}

/** Send the same link again. Pressing twice within a minute sends once. */
export async function resendInvitation(
  ctx: SchedulingContext,
  invitationId: string,
): Promise<{ invitation: InvitationView; emailSent: boolean }> {
  const actor = await authorizeScheduling(ctx);
  const row = await invitationFor(actor, invitationId);
  requireBookable(await applicationFor(actor, row.applicationId));
  if (row.status !== "open" || row.expiresAt <= new Date()) throw new SchedulingError("not_open");
  const emailSent = await email(row, ctx.actorUserId, `resent:${Math.floor(Date.now() / 60_000)}`);
  await audit(ctx, "interview_invitation.resent", row.id);
  return { invitation: await viewOf(actor, row.id), emailSent };
}

/** Kill the link. Repeating it changes nothing; a booked interview is cancelled as an interview. */
export async function revokeInvitation(
  ctx: SchedulingContext,
  invitationId: string,
): Promise<InvitationView> {
  const actor = await authorizeScheduling(ctx);
  const current = await invitationFor(actor, invitationId);

  const event = await db.transaction(async (tx) => {
    const [revoked] = await tx
      .update(interviewInvitations)
      .set({
        status: "revoked",
        closeReason: "manual",
        tokenVersion: sql`${interviewInvitations.tokenVersion} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(interviewInvitations.id, current.id),
          inArray(interviewInvitations.status, ["open", "expired"]),
        ),
      )
      .returning();
    if (!revoked) return null;
    await releaseHolds(tx, revoked.workspaceId, revoked.id);
    return announce(tx, "interview_invitation.revoked", revoked, ctx.actorUserId);
  });
  if (event) {
    await publishPersistedDomainEvents([event]);
    await audit(ctx, "interview_invitation.revoked", current.id);
  }
  const view = await viewOf(actor, current.id);
  if (view.state === "booked") throw new SchedulingError("not_open");
  return view;
}

export async function listInvitations(
  ctx: SchedulingContext,
  filter: { candidateId?: string; applicationId?: string } = {},
): Promise<InvitationView[]> {
  const actor = await authorizeScheduling(ctx);
  if ([filter.candidateId, filter.applicationId].some((id) => id !== undefined && !isUuid(id))) return [];
  const rows = await db
    .select({ invitation: interviewInvitations })
    .from(interviewInvitations)
    .innerJoin(candidates, and(eq(candidates.id, interviewInvitations.candidateId), isNull(candidates.deletedAt)))
    .where(
      and(
        eq(interviewInvitations.workspaceId, ctx.workspaceId),
        jobInScopeSql(actor, interviewInvitations.jobId),
        filter.candidateId ? eq(interviewInvitations.candidateId, filter.candidateId) : undefined,
        filter.applicationId ? eq(interviewInvitations.applicationId, filter.applicationId) : undefined,
      ),
    )
    .orderBy(desc(interviewInvitations.createdAt))
    .limit(LIST_LIMIT);
  return views(actor, rows.map((row) => row.invitation));
}

export type InvitationRecord = InvitationView & { jobId: string; createdAt: Date };

const records = async (actor: ActorAccess, rows: InterviewInvitation[]): Promise<InvitationRecord[]> => {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return (await views(actor, rows)).map((view) => ({
    ...view,
    jobId: byId.get(view.id)!.jobId,
    createdAt: byId.get(view.id)!.createdAt,
  }));
};

export async function getInvitation(ctx: SchedulingContext, invitationId: string): Promise<InvitationRecord> {
  const actor = await authorizeScheduling(ctx);
  const [record] = await records(actor, [await invitationFor(actor, invitationId)]);
  if (!record) throw new SchedulingError("not_found");
  return record;
}

/** Newest first, one row more than `limit` when there are more. */
export async function pageInvitations(
  ctx: SchedulingContext,
  filter: {
    status?: InterviewInvitation["status"];
    jobId?: string;
    applicationId?: string;
    candidateId?: string;
  },
  page: { limit: number; cursor?: { createdAt: string; id: string } | null },
): Promise<InvitationRecord[]> {
  const actor = await authorizeScheduling(ctx);
  const ids = [filter.jobId, filter.applicationId, filter.candidateId, page.cursor?.id];
  if (ids.some((id) => id !== undefined && !isUuid(id))) return [];
  const after = page.cursor ? new Date(page.cursor.createdAt) : null;
  if (after && Number.isNaN(after.getTime())) return [];
  // Milliseconds, as the cursor carries them.
  const createdAt = sql`date_trunc('milliseconds', ${interviewInvitations.createdAt})`;
  const rows = await db
    .select({ invitation: interviewInvitations })
    .from(interviewInvitations)
    .innerJoin(candidates, and(eq(candidates.id, interviewInvitations.candidateId), isNull(candidates.deletedAt)))
    .where(
      and(
        eq(interviewInvitations.workspaceId, ctx.workspaceId),
        jobInScopeSql(actor, interviewInvitations.jobId),
        filter.status ? eq(interviewInvitations.status, filter.status) : undefined,
        filter.jobId ? eq(interviewInvitations.jobId, filter.jobId) : undefined,
        filter.applicationId ? eq(interviewInvitations.applicationId, filter.applicationId) : undefined,
        filter.candidateId ? eq(interviewInvitations.candidateId, filter.candidateId) : undefined,
        after
          ? sql`(${createdAt}, ${interviewInvitations.id}) < (${after.toISOString()}::timestamptz, ${page.cursor!.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(sql`${createdAt} desc`, desc(interviewInvitations.id))
    .limit(page.limit + 1);
  return records(actor, rows.map((row) => row.invitation));
}

/** What the candidate would be offered now, and for the recruiter why not. */
export async function previewSlots(
  ctx: SchedulingContext,
  input: {
    applicationId: string;
    rules: unknown;
    offeredSlots?: TimeSlot[] | null;
    invitationId?: string;
    /** Every time of the window, not only the first ones. */
    all?: boolean;
  },
): Promise<SlotPreview> {
  const actor = await authorizeScheduling(ctx);
  const application = await applicationFor(actor, input.applicationId);
  const rules = await checkedRules(ctx.workspaceId, input.rules);
  const own = input.invitationId ? await invitationFor(actor, input.invitationId) : null;
  const { input: slotInput, sources } = await slotInputFor({
    workspaceId: ctx.workspaceId,
    candidateId: application.candidateId,
    rules,
    now: new Date(),
    invitationId: own?.id,
  });
  const offered = checkedOffer(input.offeredSlots, rules);
  const slots = computeSlots(slotInput).slots.filter((slot) => isOffered(offered, slot.startsAt));
  const explanation = explainAvailability(slotInput);
  const names = new Map(
    (
      await db
        .select({ id: user.id, name: user.name })
        .from(user)
        .where(inArray(user.id, panelOf(rules)))
    ).map((row) => [row.id, row.name]),
  );
  return {
    count: slots.length,
    slots: slots.slice(0, input.all ? slots.length : PREVIEW_SLOTS).map((slot) => slot.startsAt.toISOString()),
    candidateTimeZone: application.timeZone,
    reason: slots.length > 0 ? null : explanation.reason,
    people: explanation.people.map((person) => ({
      userId: person.userId,
      name: names.get(person.userId) ?? "",
      timeZone: slotInput.people.get(person.userId)?.timeZone ?? null,
      reason: person.reason,
      calendar: person.calendar,
      usingDefaultHours: !["own", "profile"].includes(sources.get(person.userId)?.hours ?? ""),
      notShared: sources.get(person.userId)?.notShared ?? false,
    })),
  };
}
