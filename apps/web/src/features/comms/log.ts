import "server-only";

import { and, eq, isNull, sql, type SQL } from "drizzle-orm";

import {
  applications,
  candidatePortalNotifications,
  candidates,
  db,
  jobs,
} from "@harly/db";

import { isPortalMessageId } from "@/features/candidate-messages/portal-thread";
import { addressesWithOwn } from "@/features/candidates/lifecycle/context";
import { mailThreadScopeSql } from "@/features/mailbox/data";
import { previousEmails } from "@/features/portal/email-history";
import { candidateMailAddresses } from "@/features/portal/own-addresses";
import { pendingRejectionNotices, portalNotificationIsVisible } from "@/features/portal/rejection-visibility";
import { earlierAddresses } from "@/features/privacy/candidate-export";
import {
  actorHasPermission,
  candidateScopeSql,
  isUnrestrictedScope,
  jobScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";
import { messageIdDomain } from "@/lib/email/message-id";
import { CANDIDATE_EMAIL_KINDS } from "@/lib/email/outbox-subject";
import { suppressionNote } from "@/lib/email/suppression";
import { SAMPLE_RECIPIENT_NOTE, UNKNOWN_OUTCOME_PREFIX } from "@/lib/email/outbox-processor";

import {
  COMMUNICATION_REASONS,
  type Communication,
  type CommunicationLink,
  type CommunicationReason,
  type CommunicationSender,
  type CommunicationState,
} from "./log-shared";
import { latest } from "./rejection-hold";

/**
 * Everything sent, waiting to be sent or deliberately not sent to one
 * candidate. It reads the records each channel already keeps and stores nothing
 * of its own. Team only: no candidate-facing surface may call it.
 */

export type CommunicationCursor = { createdAt: string; id: string };

const column = (name: string) => sql.raw(name);
/** A timestamp as text with its microseconds, which a JavaScript date drops. */
const exact = (value: SQL) =>
  sql<string>`to_char((${value}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null);

const offerKind = (kind: string) => kind.startsWith("offer.") || kind.startsWith("native.signature.");

const sender = (surface: string | null, name: string | null): CommunicationSender => {
  if (surface === "api" || surface === "mcp" || surface === "automation") return { type: surface, name: null };
  if (surface === "ai_chat") return { type: "assistant", name };
  return name ? { type: "user", name } : { type: "system", name: null };
};

const asReason = (value: unknown): CommunicationReason | null =>
  (COMMUNICATION_REASONS as readonly unknown[]).includes(value) ? (value as CommunicationReason) : null;

type OutboxRecord = {
  id: string;
  kind: string;
  status: string;
  lastError: string | null;
  sendAt: string | null;
  sentAt: string | null;
  accepted: boolean;
  at: string;
  applicationId: string | null;
  actorName: string | null;
  surface: string | null;
  locale: string | null;
  subject: string | null;
  stageName: string | null;
  skipped: string | null;
  threadId: string | null;
  threadSubject: string | null;
  deliveryStatus: string | null;
  threadVisible: boolean | null;
  cancelledBy: string | null;
  cancelledAt: string | null;
};

const SUPPRESSION_NOTES = (["bounce", "complaint", "unsubscribe", "manual"] as const).map(suppressionNote);

/** What happened to a queued email, from what the outbox actually knows. */
export function outboxState(
  row: Pick<OutboxRecord, "status" | "lastError" | "sendAt" | "accepted" | "skipped" | "deliveryStatus">,
  held: boolean,
  now: Date,
): { state: CommunicationState; reason: CommunicationReason | null } {
  if (row.deliveryStatus === "bounced" || row.deliveryStatus === "complained") {
    return { state: row.deliveryStatus, reason: null };
  }
  if (row.status === "sent" || row.accepted) return { state: "sent", reason: null };
  if (row.skipped) return { state: "not_sent", reason: asReason(row.skipped) };
  const error = row.lastError ?? "";
  if (row.status === "cancelled") {
    if (error === SAMPLE_RECIPIENT_NOTE) return { state: "not_sent", reason: "sample" };
    return { state: "cancelled", reason: /changed again|no longer rejected|moved/i.test(error) ? "superseded" : null };
  }
  if (row.status === "failed") {
    if (SUPPRESSION_NOTES.some((note) => error.startsWith(note))) return { state: "not_sent", reason: "suppressed" };
    if (/(does not have|no|missing) (an )?email address/i.test(error)) {
      return { state: "not_sent", reason: "no_address" };
    }
    return {
      state: "failed",
      reason: error.startsWith(UNKNOWN_OUTCOME_PREFIX) ? "unknown_outcome" : "delivery_failed",
    };
  }
  if (row.sendAt && new Date(row.sendAt) > now) return { state: held ? "held" : "scheduled", reason: null };
  return { state: "queued", reason: null };
}

/**
 * Null when the candidate does not exist for this person. Newest first, keyset
 * paged; `limit + 1` rows tell the caller whether there are more.
 */
export async function listCandidateCommunications(
  actor: WorkspaceSearchActor,
  candidateId: string,
  input: { applicationId?: string | null; cursor?: CommunicationCursor | null; limit: number },
): Promise<Communication[] | null> {
  if (!actorHasPermission(actor, "candidates:view")) return null;
  const { workspaceId } = actor;
  const [candidate] = await db
    .select({ email: candidates.email })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, workspaceId),
        eq(candidates.id, candidateId),
        isNull(candidates.deletedAt),
        candidateScopeSql(actor, candidates.id),
      ),
    )
    .limit(1);
  if (!candidate) return null;

  const ref = { workspaceId, candidateId };
  const { mail: addresses } = await candidateMailAddresses({
    workspaceId,
    profile: candidate.email,
    others: (
      await Promise.all([addressesWithOwn(db, ref), previousEmails(workspaceId, candidateId), earlierAddresses(ref)])
    ).flat(),
  });
  /** `isMailOfCandidate`'s address rule over one address, `Name <a@b>` included. */
  const isTheirs = (value: SQL) =>
    addresses.size === 0
      ? sql`false`
      : sql`lower(btrim(coalesce(substring(${value} from '<([^<>[:space:]]+)>'), ${value}))) in (${sql.join(
          [...addresses].map((address) => sql`${address}`),
          sql`, `,
        )})`;

  const restricted = !isUnrestrictedScope(actor.scope);
  const visible = await db
    .select({ id: applications.id, jobTitle: jobs.title })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .where(
      and(
        eq(applications.workspaceId, workspaceId),
        eq(applications.candidateId, candidateId),
        restricted ? and(isNull(jobs.deletedAt), jobScopeSql(actor)) : undefined,
      ),
    );
  const jobTitles = new Map(visible.map((row) => [row.id, row.jobTitle]));
  const applicationIds = [...jobTitles.keys()];
  const only = input.applicationId;
  if (only && !jobTitles.has(only)) return [];

  /** The application filter and job scope, over a text or uuid expression. */
  const inApplications = (value: SQL) => {
    if (only) return sql`${value}::text = ${only}`;
    if (!restricted) return sql`true`;
    if (applicationIds.length === 0) return sql`${value} is null`;
    return sql`(${value} is null or ${value}::text in (${sql.join(applicationIds.map((id) => sql`${id}`), sql`, `)}))`;
  };
  const before = (at: SQL, id: SQL) =>
    input.cursor
      ? sql`(${at}, ${id}) < (${input.cursor.createdAt}::timestamptz, ${input.cursor.id}::uuid)`
      : sql`true`;
  const newest = (at: string, id: string) =>
    sql`order by ${column(at)} desc, ${column(id)} desc limit ${input.limit + 1}`;
  const threadVisible = mailThreadScopeSql(actor) ?? sql`true`;
  const run = async <T>(query: SQL) => (await db.execute(query)) as unknown as T[];
  const kinds = sql.join(CANDIDATE_EMAIL_KINDS.map((kind) => sql`${kind}`), sql`, `);
  const now = new Date();

  const [queued, messages, legacy, notices, decisions, leftOut] = await Promise.all([
    run<OutboxRecord>(sql`
      select o.id, o.kind, o.status, o.last_error as "lastError", o.send_at as "sendAt", o.sent_at as "sentAt",
        (o.provider_message_id is not null or o.sent_at is not null) as accepted,
        ${exact(column("o.created_at"))} as at, o.application_id as "applicationId",
        u.name as "actorName", move.surface,
        o.payload ->> 'recipientLocale' as locale, o.payload ->> 'subject' as subject,
        o.payload ->> 'stageName' as "stageName", o.payload ->> 'skipped' as skipped,
        o.payload ->> 'cancelledAt' as "cancelledAt",
        (select name from "user" where id = o.payload ->> 'cancelledBy') as "cancelledBy",
        copy.thread_id as "threadId", copy.subject as "threadSubject",
        copy.delivery_status as "deliveryStatus", copy.visible as "threadVisible"
      from email_outbox o
      left join "user" u on u.id = o.actor_id
      left join lateral (
        select mail_messages.thread_id, mail_messages.subject, mail_messages.delivery_status,
          (${threadVisible}) as visible
        from mail_messages join mail_threads on mail_threads.id = mail_messages.thread_id
        where mail_messages.workspace_id = ${workspaceId} and mail_messages.candidate_id = ${candidateId}
          -- Equality, so the unique index finds it however long the thread is.
          and mail_messages.message_id = '<' || o.id::text || ${`@${messageIdDomain()}>`}
        limit 1
      ) copy on true
      left join lateral (
        -- The email is keyed by the stage history row, written with the activity
        -- entry of the same change, so the two share a timestamp.
        select e.metadata ->> 'surface' as surface
        from application_stage_history h
        join activity_events e on e.entity_type = 'application' and e.entity_id = h.application_id
          and e.workspace_id = h.workspace_id and e.type = 'stage.changed' and e.created_at = h.created_at
        where o.dedupe_key ~ '^pipeline:[0-9a-f-]{36}$' and h.id = substr(o.dedupe_key, 10)::uuid
          and h.workspace_id = o.workspace_id
        limit 1
      ) move on true
      where o.workspace_id = ${workspaceId} and o.candidate_id = ${candidateId} and o.kind in (${kinds})
        and ${inApplications(sql`o.application_id`)} and ${before(sql`o.created_at`, sql`o.id`)}
      ${newest("o.created_at", "o.id")}`),
    run<{
      id: string; at: string; receivedAt: string; applicationId: string | null; threadId: string;
      subject: string; from: string; messageId: string | null; portalAt: string | null;
      deliveryStatus: string | null; visible: boolean;
    }>(sql`
      select mail_messages.id, ${exact(column("mail_messages.received_at"))} as at,
        mail_messages.received_at as "receivedAt", mail_messages.application_id as "applicationId",
        mail_messages.thread_id as "threadId", mail_messages.subject, mail_messages.from_email as "from",
        mail_messages.message_id as "messageId", mail_threads.portal_at as "portalAt",
        mail_messages.delivery_status as "deliveryStatus", (${threadVisible}) as visible
      from mail_messages join mail_threads on mail_threads.id = mail_messages.thread_id
      where mail_messages.workspace_id = ${workspaceId} and mail_messages.candidate_id = ${candidateId}
        -- Sent to them and not written by them, whichever way it was imported: their
        -- threads also hold mail between teammates. A reply written in Harly is to
        -- them whatever their address is now; what they wrote there never counts.
        and (
          coalesce(mail_messages.message_id, '') like '<portal-reply.%'
          or (
            coalesce(mail_messages.message_id, '') not like '<portal.%'
            and not ${isTheirs(sql`mail_messages.from_email`)}
            and exists (
              select 1 from jsonb_array_elements_text(
                case when jsonb_typeof(mail_messages.to_emails) = 'array' then mail_messages.to_emails else '[]'::jsonb end
              ) as recipient(address)
              where ${isTheirs(sql`recipient.address`)}
            )
          )
        )
        -- An email the outbox sent is listed once, as the outbox row.
        -- Uncorrelated, so it is read once and hashed.
        and coalesce(substring(mail_messages.message_id from '^<([0-9a-f-]{36})@'), '') not in (
          select o.id::text from email_outbox o
          where o.workspace_id = ${workspaceId} and o.candidate_id = ${candidateId} and o.kind in (${kinds})
        )
        and ${inApplications(sql`mail_messages.application_id`)}
        and ${before(sql`mail_messages.received_at`, sql`mail_messages.id`)}
      ${newest("mail_messages.received_at", "mail_messages.id")}`),
    run<{ id: string; at: string; applicationId: string | null; subject: string; status: string; authorName: string | null }>(sql`
      select m.id, ${exact(column("m.created_at"))} as at, m.application_id as "applicationId", m.subject,
        m.status, u.name as "authorName"
      from candidate_messages m left join "user" u on u.id = m.author_id
      where m.workspace_id = ${workspaceId} and m.candidate_id = ${candidateId}
        and ${isTheirs(sql`m.to_email`)} and not ${isTheirs(sql`coalesce(m.from_email, '')`)}
        and not exists (
          select 1 from mail_unification_migrations x
          where x.workspace_id = m.workspace_id and x.candidate_message_id = m.id
        )
        and ${inApplications(sql`m.application_id`)} and ${before(sql`m.created_at`, sql`m.id`)}
      ${newest("m.created_at", "m.id")}`),
    db
      .select({
        id: candidatePortalNotifications.id,
        type: candidatePortalNotifications.type,
        title: candidatePortalNotifications.title,
        params: candidatePortalNotifications.params,
        applicationId: sql<string | null>`${candidatePortalNotifications.metadata} ->> 'applicationId'`,
        at: exact(column("candidate_portal_notifications.created_at")),
        createdAt: candidatePortalNotifications.createdAt,
        visible: sql<boolean>`${portalNotificationIsVisible()}`,
      })
      .from(candidatePortalNotifications)
      .where(
        and(
          eq(candidatePortalNotifications.workspaceId, workspaceId),
          eq(candidatePortalNotifications.candidateId, candidateId),
          // A message is listed as the message itself.
          sql`${candidatePortalNotifications.type} <> 'message_received'`,
          inApplications(sql`${candidatePortalNotifications.metadata} ->> 'applicationId'`),
          before(
            sql`${candidatePortalNotifications.createdAt}`,
            sql`${candidatePortalNotifications.id}`,
          ),
        ),
      )
      .orderBy(sql`${candidatePortalNotifications.createdAt} desc, ${candidatePortalNotifications.id} desc`)
      .limit(input.limit + 1),
    applicationIds.length === 0
      ? Promise.resolve([])
      : run<{
          id: string; at: string; applicationId: string; reason: string; surface: string | null;
          actorName: string | null; stageName: string | null;
        }>(sql`
          select e.id, ${exact(column("e.created_at"))} as at, e.entity_id as "applicationId",
            e.metadata -> 'candidateEmail' ->> 'reason' as reason, e.metadata ->> 'surface' as surface,
            u.name as "actorName", s.name as "stageName"
          from activity_events e
          left join "user" u on u.id = e.actor_id
          left join job_stages s on s.id::text = e.metadata ->> 'toStageId'
          where e.entity_type = 'application'
            and e.entity_id in (${sql.join(applicationIds.map((id) => sql`${id}::uuid`), sql`, `)})
            and e.workspace_id = ${workspaceId} and e.type = 'stage.changed'
            and e.metadata -> 'candidateEmail' ->> 'send' = 'false'
            -- Reordering inside a stage sends nothing and says nothing.
            and (e.metadata -> 'candidateEmail' ->> 'reason' <> 'not_applicable'
              or e.metadata ->> 'status' <> 'active')
            and ${inApplications(sql`e.entity_id`)} and ${before(sql`e.created_at`, sql`e.id`)}
          ${newest("e.created_at", "e.id")}`),
    run<{ id: string; at: string; applicationId: string | null; reason: string; actorName: string | null }>(sql`
      select i.id, ${exact(column("i.processed_at"))} as at, i.application_id as "applicationId",
        i.reason_code as reason, u.name as "actorName"
      from bulk_operation_items i
      join bulk_operations b on b.id = i.operation_id and b.workspace_id = i.workspace_id
      left join "user" u on u.id = b.created_by_id
      where i.workspace_id = ${workspaceId} and i.candidate_id = ${candidateId} and b.action = 'email'
        and i.status in ('skipped', 'failed') and i.processed_at is not null
        and i.reason_code in ('consentEnded', 'cannotEmail', 'missingValue')
        and ${inApplications(sql`i.application_id`)} and ${before(sql`i.processed_at`, sql`i.id`)}
      ${newest("i.processed_at", "i.id")}`),
  ]);

  // Only a waiting email needs to know whether it waits because of a rejection.
  const waiting = [
    ...new Set(
      queued.flatMap((row) =>
        row.status === "pending" && row.sendAt && new Date(row.sendAt) > now && row.applicationId
          ? [row.applicationId]
          : [],
      ),
    ),
  ];
  const holds = waiting.length
    ? await pendingRejectionNotices(workspaceId, waiting, now)
    : new Map<string, Date>();

  const mayViewOffers =
    actorHasPermission(actor, "offers:manage") || actorHasPermission(actor, "offers:decide");
  const about = (applicationId: string | null) => ({
    applicationId,
    jobTitle: applicationId ? (jobTitles.get(applicationId) ?? null) : null,
  });
  const linkTo = (type: CommunicationLink["type"], id: string | null): CommunicationLink | null =>
    id ? { type, id } : null;
  const blank = {
    scheduledFor: null,
    sentAt: null,
    reason: null,
    locale: null,
    subject: null,
    stageName: null,
    notice: null,
    cancellable: false,
    cancelled: null,
  };

  const items: Communication[] = [
    ...queued.map((row): Communication => {
      const restrictedOffer = offerKind(row.kind) && !mayViewOffers;
      // A thread this person may not open keeps its subject, wherever it is copied.
      const private_ = restrictedOffer || row.threadVisible === false;
      const { state, reason } = outboxState(row, holds.has(row.applicationId ?? ""), now);
      return {
        ...blank,
        ...about(row.applicationId),
        id: row.id,
        kind: row.kind,
        channel: "email",
        state,
        reason,
        at: row.at,
        scheduledFor: state === "scheduled" || state === "held" ? iso(row.sendAt) : null,
        sentAt: iso(row.sentAt),
        sender: row.kind === "automation.email" ? { type: "automation", name: null } : sender(row.surface, row.actorName),
        locale: row.locale,
        subject: private_ ? null : (row.threadSubject ?? row.subject),
        stageName: row.stageName,
        // Only what "Don't send" stops: a rejection is stopped by reopening.
        cancellable:
          row.kind === "pipeline.stage" &&
          (state === "scheduled" || state === "held") &&
          actorHasPermission(actor, "candidates:move"),
        cancelled:
          state === "cancelled" && row.cancelledAt ? { by: row.cancelledBy, at: row.cancelledAt } : null,
        link: restrictedOffer
          ? null
          : row.threadId && row.threadVisible
            ? { type: "thread", id: row.threadId }
            : linkTo(
                row.kind.startsWith("interview.") ? "interview" : offerKind(row.kind) ? "offer" : "application",
                row.applicationId,
              ),
      };
    }),
    ...messages.map((row): Communication => ({
      ...blank,
      ...about(row.applicationId),
      id: row.id,
      kind: "message",
      channel: row.portalAt && row.applicationId && isPortalMessageId(row.messageId, row.applicationId) ? "portal" : "email",
      state: row.deliveryStatus === "bounced" || row.deliveryStatus === "complained" ? row.deliveryStatus : "sent",
      at: row.at,
      sentAt: iso(row.receivedAt),
      sender: { type: "mailbox", name: row.from },
      subject: row.visible ? row.subject : null,
      link: row.visible ? { type: "thread", id: row.threadId } : null,
    })),
    ...legacy.map((row): Communication => ({
      ...blank,
      ...about(row.applicationId),
      id: row.id,
      kind: "message",
      channel: "email",
      state: row.status === "failed" ? "failed" : "sent",
      at: row.at,
      sender: sender(null, row.authorName),
      subject: row.subject,
      link: null,
    })),
    ...notices.map((row): Communication => {
      const offerNotice = row.type.startsWith("offer") && !mayViewOffers;
      return {
        ...blank,
        ...about(row.applicationId),
        id: row.id,
        kind: "portal.notice",
        channel: "portal",
        state: row.visible ? "sent" : row.createdAt > now ? "held" : "cancelled",
        at: row.at,
        scheduledFor: !row.visible && row.createdAt > now ? row.createdAt.toISOString() : null,
        sender: null,
        notice: { type: row.type, title: row.title, params: offerNotice ? null : row.params },
        link: offerNotice ? null : linkTo("application", row.applicationId),
      };
    }),
    ...decisions.map((row): Communication => ({
      ...blank,
      ...about(row.applicationId),
      id: row.id,
      kind: "stage.email",
      channel: "email",
      state: "not_sent",
      reason: asReason(row.reason),
      at: row.at,
      sender: sender(row.surface, row.actorName),
      stageName: row.stageName,
      link: { type: "application", id: row.applicationId },
    })),
    ...leftOut.map((row): Communication => ({
      ...blank,
      ...about(row.applicationId),
      id: row.id,
      kind: "candidate.bulk",
      channel: "email",
      state: "not_sent",
      reason:
        row.reason === "consentEnded" ? "consent_ended" : row.reason === "missingValue" ? "missing_value" : "unreachable",
      at: row.at,
      sender: sender(null, row.actorName),
      link: null,
    })),
  ];

  // Same width and zone, so text order is time order; uuid text order is uuid order.
  return items
    .sort((a, b) => (a.at === b.at ? (a.id < b.id ? 1 : -1) : a.at < b.at ? 1 : -1))
    .slice(0, input.limit + 1);
}

/** The latest of the rejections the candidate has not been told about, for the warning above the log. */
export async function heldRejectionNotice(workspaceId: string, applicationIds: string[]): Promise<Date | null> {
  if (applicationIds.length === 0) return null;
  return latest([...(await pendingRejectionNotices(workspaceId, applicationIds)).values()]);
}
