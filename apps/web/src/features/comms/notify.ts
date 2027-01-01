import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import { applications, candidates, db, user, workspaceSettings } from "@harly/db";

import { withNotificationCopy, type NotificationCopy } from "@/features/notifications/copy";
import { maskNotice } from "@/features/notifications/mask";
import { messagesFor } from "@/i18n/catalogs";
import { translatorFor } from "@/i18n/translator";
import { enqueueEmailOutbox } from "@/lib/email/outbox-processor";

import {
  decideMany,
  type CommsDatabase,
  type CommsEvent,
  type DecideInput,
  type Decision,
} from "./decide";
import { enqueueTeamEmail } from "./enqueue-team-email";
import {
  CALENDAR_EMAIL_TYPES,
  kindForType,
  NOTIFICATION_KINDS,
  OWN_EMAIL_TYPES,
} from "./kinds";
import { queueTeamItems, type QueueItem, type TeamSubject } from "./queue";
import { loadSchedules } from "./schedules";
import { writeNotices, type NoticeRow } from "./write";

/** An existing outbox kind and its payload for one recipient. */
export type NotifyEmail = {
  kind: string;
  payload: (to: { userId: string | null; email: string }) => Record<string, unknown>;
};

export type NotifyInput = DecideInput & {
  /** One per occurrence; repeating a call, even concurrently, delivers nothing twice. */
  dedupeKey: string;
  href?: string;
  /** Catalog key, so the inbox renders the notice in the viewer's language. */
  copy?: NotificationCopy;
  /** The stored text; the English catalog entry when omitted. */
  title?: string;
  body?: string | null;
  /** Stored as `notifications.type`; default the kind of a team event. */
  notificationType?: string;
  metadata?: Record<string, unknown>;
  /**
   * Who the notice is from, when they may also receive it (`actorUserId` never
   * does); default `actorUserId`.
   */
  actorId?: string | null;
  /**
   * Sent to the team members whose email mode is not `off`. Without it, those
   * who asked for email about this kind are queued a generic line.
   */
  teamEmail?: NotifyEmail;
  /** For the queued team email, when it differs from the notice's `dedupeKey`. */
  emailDedupeKey?: string;
  /** Queued when the candidate is to be emailed. Portal notices stay with the caller. */
  candidateEmail?: NotifyEmail;
};

/** `notifyMany()` for one event. */
export async function notify(
  input: NotifyInput,
  database: CommsDatabase = db,
): Promise<Decision> {
  return (await notifyMany([input], database)).decisions[0]!;
}

/**
 * Decide, then deliver: in-app notices and queued email, with one set of queries
 * however many events and members. The email is left for the outbox worker (or
 * the caller) to process.
 *
 * A bulk operation that passes the same `dedupeKey` for every record, such as
 * one naming its operation id, tells each member once.
 */
export async function notifyMany(
  inputs: readonly NotifyInput[],
  database: CommsDatabase = db,
): Promise<{ decisions: Decision[]; created: number }> {
  const decisions = await decideMany(inputs, database);
  const masked = await withoutNames(inputs, database);
  const notices: NoticeRow[] = [];
  inputs.forEach((input, index) => {
    const type = input.notificationType ?? defaultType(input.event);
    if (!kindForType(type) && !(type in NOTIFICATION_KINDS)) {
      throw new Error(`Unregistered notification type: ${type}`);
    }
    const text = input.title === undefined ? englishCopy(type, input.copy) : null;
    const stored = masked(input, {
      title: input.title ?? text!.title,
      body: input.body ?? text?.body ?? null,
      metadata: input.copy ? withNotificationCopy(input.metadata, input.copy) : input.metadata,
    });
    for (const row of decisions[index]!.team) {
      if (!row.inApp) continue;
      notices.push({
        workspaceId: input.workspaceId,
        userId: row.userId,
        actorId: input.actorId ?? input.actorUserId,
        type,
        title: stored.title,
        body: stored.body,
        href: input.href ?? null,
        metadata: stored.metadata ?? null,
        dedupeKey: input.dedupeKey,
      });
    }
  });
  const created = await writeNotices(notices, database);
  for (const [index, input] of inputs.entries()) {
    await queueEmails(input, decisions[index]!, database);
  }
  await queueChosenEmails(inputs, decisions, database);
  return { decisions, created };
}

type Stored = { title: string; body: string | null; metadata: Record<string, unknown> | undefined };

/**
 * "Review without names": what is stored never holds a candidate's name,
 * whoever writes the notice. Same rule as reading one (`maskNotice`), for the
 * workspaces that have it on.
 */
async function withoutNames(inputs: readonly NotifyInput[], database: CommsDatabase) {
  const reader = database as typeof db;
  const workspaceIds = [...new Set(inputs.map((input) => input.workspaceId))];
  const settings = workspaceIds.length
    ? await reader
        .select({ workspaceId: workspaceSettings.organizationId })
        .from(workspaceSettings)
        .where(
          and(
            inArray(workspaceSettings.organizationId, workspaceIds),
            eq(workspaceSettings.aiResumeAnonymization, true),
          ),
        )
    : [];
  const on = new Set(settings.map((row) => row.workspaceId));
  const about = inputs.filter((input) => on.has(input.workspaceId));
  const ids = about.flatMap((input) => ("applicationId" in input.event && input.event.applicationId) || []);
  const candidateIds = about.flatMap((input) => ("candidateId" in input.event && input.event.candidateId) || []);
  const person = {
    workspaceId: candidates.workspaceId,
    candidateId: candidates.id,
    firstName: candidates.firstName,
    lastName: candidates.lastName,
    email: candidates.email,
    phone: candidates.phone,
  };
  const byApplication = ids.length
    ? await reader
        .select({ ...person, applicationId: applications.id })
        .from(applications)
        .innerJoin(candidates, eq(candidates.id, applications.candidateId))
        .where(inArray(applications.id, ids))
    : [];
  const byId = candidateIds.length
    ? await reader.select(person).from(candidates).where(inArray(candidates.id, candidateIds))
    : [];

  return (input: NotifyInput, stored: Stored): Stored => {
    if (!on.has(input.workspaceId)) return stored;
    const { event } = input;
    const people = [
      ...byApplication.filter((row) => "applicationId" in event && row.applicationId === event.applicationId),
      ...byId.filter((row) => "candidateId" in event && row.candidateId === event.candidateId),
    ].filter((row) => row.workspaceId === input.workspaceId);
    const aboutCandidate = people.length > 0;
    const hidden = translatorFor("en", "labels.notifications")("hiddenName");
    return maskNotice(stored, people, hidden, aboutCandidate);
  };
}

async function queueEmails(input: NotifyInput, decision: Decision, database: CommsDatabase) {
  const { event, workspaceId, dedupeKey } = input;
  const actorId = input.actorUserId ?? undefined;

  const emailed = decision.team.filter((row) => row.email.mode !== "off");
  if (input.teamEmail && emailed.length > 0) {
    const addresses = await database
      .select({ userId: user.id, email: user.email })
      .from(user)
      .where(
        inArray(
          user.id,
          emailed.map((row) => row.userId),
        ),
      );
    for (const to of addresses) {
      const { mode } = emailed.find((row) => row.userId === to.userId)!.email;
      if (mode === "off") continue;
      await enqueueTeamEmail({
        workspaceId,
        userId: to.userId,
        mode,
        kind: input.teamEmail.kind,
        payload: input.teamEmail.payload(to),
        about: subjectOf(input),
        dedupeKey: `${dedupeKey}:${to.userId}`,
        actorId,
        database,
        now: input.now,
      });
    }
  }

  const candidate = decision.candidate;
  const queued = candidate?.send ? candidate : candidate?.queue;
  if (input.candidateEmail && queued && event.kind !== "team") {
    const [to] = await database
      .select({ email: candidates.email })
      .from(candidates)
      .leftJoin(applications, eq(applications.candidateId, candidates.id))
      .where(
        and(
          eq(candidates.workspaceId, workspaceId),
          event.kind === "candidate_message"
            ? eq(candidates.id, event.candidateId)
            : eq(applications.id, event.applicationId),
        ),
      )
      .limit(1);
    if (to) {
      await enqueueEmailOutbox(
        workspaceId,
        input.candidateEmail.kind,
        input.candidateEmail.payload({ userId: null, email: to.email }),
        dedupeKey,
        actorId,
        database as typeof db,
        queued.sendAt ? { sendAt: queued.sendAt } : undefined,
      );
    }
  }
}

function subjectOf(input: NotifyInput): TeamSubject {
  const { event, metadata } = input;
  const actor = input.actorId ?? input.actorUserId;
  return {
    type: input.notificationType ?? defaultType(event),
    candidateId: "candidateId" in event ? event.candidateId : null,
    applicationId: "applicationId" in event ? event.applicationId : null,
    jobId: event.kind === "team" ? event.jobId : null,
    params: {
      actorId: actor,
      noteId: typeof metadata?.noteId === "string" ? metadata.noteId : null,
    },
  };
}

/** A digest line for whoever asked for email about a kind nothing else emails. */
async function queueChosenEmails(
  inputs: readonly NotifyInput[],
  decisions: readonly Decision[],
  database: CommsDatabase,
) {
  const wanted = inputs.flatMap((input, index) => {
    if (input.teamEmail) return [];
    const subject = subjectOf(input);
    if (OWN_EMAIL_TYPES.has(subject.type)) return [];
    return decisions[index]!.team.flatMap(({ userId, email }) => {
      if (!email.chosen || email.mode === "off") return [];
      if (email.mode === "now" && CALENDAR_EMAIL_TYPES.has(subject.type)) return [];
      const mode = email.mode === "now" ? ("deferred" as const) : email.mode;
      return [{ input, subject, userId, mode }];
    });
  });
  if (wanted.length === 0) return;
  // `decideMany` took the events of one workspace.
  const { workspaceId } = inputs[0]!;
  const schedules = await loadSchedules(
    workspaceId,
    [...new Set(wanted.map((row) => row.userId))],
    database,
  );
  const items: QueueItem[] = wanted.flatMap(({ input, subject, userId, mode }) => {
    const schedule = schedules.get(userId);
    return schedule
      ? [
          {
            ...subject,
            workspaceId,
            userId,
            mode,
            schedule,
            dedupeKey: input.emailDedupeKey ?? input.dedupeKey,
          },
        ]
      : [];
  });
  await queueTeamItems(items, database, inputs[0]!.now);
}

function defaultType(event: CommsEvent): string {
  if (event.kind === "team") return event.type;
  if (event.kind === "rejection") return "application.rejected";
  if (event.kind === "reactivation") return "application.status_changed";
  return "application.stage_changed";
}

/** The English text stored beside the catalog key, for a reader without it. */
function englishCopy(type: string, copy?: NotificationCopy): { title: string; body?: string } {
  if (!copy) return { title: type };
  const catalog = (
    messagesFor("en") as {
      labels: { notifications?: Record<string, { title?: string; body?: string }> };
    }
  ).labels.notifications;
  const entry = catalog?.[copy.key];
  if (!entry?.title) return { title: type };
  const t = translatorFor("en", `labels.notifications.${copy.key}`);
  return {
    title: t("title", copy.values),
    ...(entry.body ? { body: t("body", copy.values) } : {}),
  };
}
