import "server-only";

import { and, eq, sql } from "drizzle-orm";

import { db, notifications, member, jobHiringTeam, mailThreads } from "@harly/db";

import {
  WEBHOOK_EVENT_LABELS,
  webhookEventLabelKey,
  type WebhookEvent,
} from "@/server/webhooks/events";
import { emitRealtimeInvalidation } from "@/server/events/emit";
import { REALTIME_EVENTS } from "@/server/events/registry";
import {
  withNotificationCopy,
  type NotificationCopy,
} from "@/features/notifications/copy";

type NotifyParams = {
  database?: typeof db;
  workspaceId: string;
  recipientIds: string[];
  actorId?: string;
  type: string;
  title: string;
  body?: string;
  href?: string;
  metadata?: Record<string, unknown>;
  /** Catalog key + values so the inbox renders this in the viewer's language. */
  copy?: NotificationCopy;
  dedupeKey?: string;
};

export async function createNotification(params: NotifyParams): Promise<void> {
  const { database = db, recipientIds, copy, ...rest } = params;
  const metadata = copy
    ? withNotificationCopy(rest.metadata, copy)
    : rest.metadata;
  if (recipientIds.length === 0) return;

  const unique = [...new Set(recipientIds)];

  await database
    .insert(notifications)
    .values(
      unique.map((userId) => ({
        ...rest,
        userId,
        actorId: rest.actorId ?? null,
        body: rest.body ?? null,
        href: rest.href ?? null,
        metadata: metadata ?? null,
        dedupeKey: rest.dedupeKey ?? null,
      })),
    )
    .onConflictDoNothing({
      target: [
        notifications.workspaceId,
        notifications.userId,
        notifications.dedupeKey,
      ],
    });

  void emitRealtimeInvalidation({
    eventName: REALTIME_EVENTS.NOTIFICATIONS_INVALIDATE,
    workspaceId: rest.workspaceId,
  }).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Recipient resolution
// ---------------------------------------------------------------------------

async function getWorkspaceMemberIds(workspaceId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: member.userId })
    .from(member)
    .where(eq(member.organizationId, workspaceId));
  return rows.map((r) => r.userId);
}

/** Owners/admins receive workspace-wide events, regardless of job assignment. */
async function getWorkspaceAdminIds(workspaceId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: member.userId })
    .from(member)
    .where(
      and(
        eq(member.organizationId, workspaceId),
        sql`${member.role} in ('owner', 'admin')`,
      ),
    );
  return rows.map((r) => r.userId);
}

async function getJobTeamMemberIds(
  workspaceId: string,
  jobId: string,
): Promise<string[]> {
  const rows = await db
    .select({ userId: jobHiringTeam.userId })
    .from(jobHiringTeam)
    .where(
      and(
        eq(jobHiringTeam.workspaceId, workspaceId),
        eq(jobHiringTeam.jobId, jobId),
      ),
    );
  return rows.map((r) => r.userId);
}

/** The member a thread is assigned to, if any. */
async function getThreadOwnerId(workspaceId: string, threadId: string): Promise<string | null> {
  const [row] = await db
    .select({ ownerId: mailThreads.ownerId })
    .from(mailThreads)
    .where(and(eq(mailThreads.id, threadId), eq(mailThreads.workspaceId, workspaceId)))
    .limit(1);
  return row?.ownerId ?? null;
}

/**
 * Notify the team when a reply reaches the workspace, whichever way it arrived
 * (provider webhook or the connected mailbox).
 *
 * - A reply tied to a job goes to that job's hiring team (or every member when
 *   the job has no team), plus the thread's owner when someone is assigned.
 * - A reply from a known candidate with no job, or an unlinked message from an
 *   unknown sender, goes to the owners and admins, who triage the Inbox.
 *
 * This bypasses the outbound-webhook event registry deliberately: inbound
 * email is a first-class mailbox concern, not an externally delivered event.
 * It is in-app only: there is no per-user email notification preference to
 * honor yet.
 */
export async function notifyInboundEmail(params: {
  workspaceId: string;
  jobId: string | null;
  candidateId: string | null;
  candidateName: string;
  subject: string;
  messageId?: string;
  threadId?: string;
}): Promise<void> {
  try {
    let recipientIds: string[];
    if (params.jobId) {
      recipientIds = await getJobTeamMemberIds(params.workspaceId, params.jobId);
      if (recipientIds.length === 0) {
        recipientIds = await getWorkspaceMemberIds(params.workspaceId);
      }
    } else {
      recipientIds = await getWorkspaceAdminIds(params.workspaceId);
    }
    if (params.threadId) {
      const ownerId = await getThreadOwnerId(params.workspaceId, params.threadId);
      if (ownerId) recipientIds.push(ownerId);
    }

    await createNotification({
      workspaceId: params.workspaceId,
      recipientIds,
      type: "email.received",
      title: `${params.candidateName} replied`,
      body: params.subject || "New candidate reply",
      href: params.threadId
        ? `/dashboard/inbox?thread=${params.threadId}`
        : params.candidateId
          ? `/dashboard/candidates/${params.candidateId}`
          : "/dashboard/inbox",
      metadata: {
        candidateId: params.candidateId,
        jobId: params.jobId,
        threadId: params.threadId ?? null,
      },
      copy: params.subject
        ? { key: "candidateReplied", values: { candidateName: params.candidateName } }
        : { key: "candidateRepliedNoSubject", values: { candidateName: params.candidateName } },
      dedupeKey: params.messageId ? `email:${params.messageId}` : undefined,
    });
  } catch (error) {
    console.error("[notify] inbound email notify failed", {
      workspaceId: params.workspaceId,
      error,
    });
  }
}

/**
 * Tell the owners and admins that a candidate asked, from the portal, for their
 * data to be erased. The request has a legal deadline, so nobody should find
 * out by chance.
 */
export async function notifyPrivacyRequest(params: {
  workspaceId: string;
  candidateId: string;
  candidateName: string;
  requestId: string;
}): Promise<void> {
  try {
    await createNotification({
      workspaceId: params.workspaceId,
      recipientIds: await getWorkspaceAdminIds(params.workspaceId),
      type: "privacy.request",
      title: `${params.candidateName} asked to erase their data`,
      body: "Review the request on the candidate's profile.",
      href: `/dashboard/candidates/${params.candidateId}`,
      metadata: { candidateId: params.candidateId, requestId: params.requestId },
      copy: { key: "privacyRequestReceived", values: { candidateName: params.candidateName } },
      dedupeKey: `privacy-request:${params.requestId}`,
    });
  } catch (error) {
    console.error("[notify] privacy request notify failed", {
      workspaceId: params.workspaceId,
      error,
    });
  }
}

/**
 * Tell the sender and the workspace admins that a candidate email did not
 * arrive: it ran out of retries, the address bounced, or the recipient marked
 * it as spam. Candidate email that fails silently is the worst outcome for a
 * hiring team, so this always creates an in-app notification (there is no
 * per-user email preference to consult).
 */
export async function notifyEmailDeliveryProblem(params: {
  workspaceId: string;
  outboxId: string;
  problem: "failed" | "bounced" | "complained";
  recipientEmail: string | null;
  actorId?: string | null;
  detail?: string | null;
}): Promise<void> {
  try {
    const recipientIds = [
      ...(params.actorId ? [params.actorId] : []),
      ...(await getWorkspaceAdminIds(params.workspaceId)),
    ];
    const recipient = params.recipientEmail ?? "";
    const titles = {
      failed: `Email to ${recipient} could not be delivered`,
      bounced: `Email to ${recipient} bounced`,
      complained: `${recipient} marked an email as spam`,
    } as const;
    const copyKeys = {
      failed: "emailDeliveryFailed",
      bounced: "emailBounced",
      complained: "emailComplained",
    } as const;
    await createNotification({
      workspaceId: params.workspaceId,
      recipientIds,
      type: `email.${params.problem}`,
      title: titles[params.problem],
      body: params.detail ?? undefined,
      href: "/settings/email",
      metadata: { outboxId: params.outboxId, problem: params.problem },
      copy: { key: copyKeys[params.problem], values: { recipient } },
      dedupeKey: `email-${params.problem}:${params.outboxId}`,
    });
  } catch (error) {
    console.error("[notify] email delivery problem notify failed", {
      workspaceId: params.workspaceId,
      error,
    });
  }
}

// ---------------------------------------------------------------------------
// Event → in-app notification bridge
// ---------------------------------------------------------------------------

type EventPayload = Record<string, unknown>;

function extractIds(data: EventPayload) {
  const candidate = data.candidate as Record<string, unknown> | undefined;
  const application = data.application as Record<string, unknown> | undefined;
  const job = data.job as Record<string, unknown> | undefined;
  const interview = data.interview as Record<string, unknown> | undefined;

  const candidateName =
    (candidate?.name as string) ??
    (application?.candidateName as string) ??
    (data.candidateName as string) ??
    null;
  const jobTitle =
    (job?.title as string) ??
    (application?.jobTitle as string) ??
    (data.jobTitle as string) ??
    null;
  const jobId =
    (job?.id as string) ??
    (application?.jobId as string) ??
    (interview?.jobId as string) ??
    (data.jobId as string) ??
    null;
  const candidateId =
    (candidate?.id as string) ??
    (application?.candidateId as string) ??
    (data.candidateId as string) ??
    null;

  return { candidateName, jobTitle, jobId, candidateId };
}

function buildTitle(
  event: WebhookEvent,
  candidateName: string | null,
  jobTitle: string | null,
  data: EventPayload = {},
): string {
  const label = WEBHOOK_EVENT_LABELS[event] ?? event;

  if (event === "application.created" && candidateName) {
    return `${candidateName} applied`;
  }
  if (event === "application.hired" && candidateName) {
    return `${candidateName} was hired`;
  }
  if (event === "application.rejected" && candidateName) {
    return `${candidateName} was rejected`;
  }
  if (event === "application.stage_changed" && candidateName && jobTitle) {
    return `${candidateName} moved stage , ${jobTitle}`;
  }
  if (event === "application.stage_changed" && candidateName) {
    return `${candidateName} moved stage`;
  }
  if (event === "candidate.created" && candidateName) {
    return `${candidateName} added as candidate`;
  }
  if (event === "interview.scheduled" && candidateName) {
    return `Interview with ${candidateName}`;
  }
  if (event === "interview.canceled" && candidateName) {
    return `Interview with ${candidateName} canceled`;
  }
  if (event === "interview.completed" && candidateName) {
    return `Interview with ${candidateName} completed`;
  }
  if (event === "interview.rescheduled" && candidateName) {
    return `Interview with ${candidateName} rescheduled`;
  }
  if (event === "job.published" && jobTitle) {
    return `${jobTitle} published`;
  }
  if (event === "job.closed" && jobTitle) {
    if (data.reason === "filled") return `${jobTitle} is filled and closed`;
    if (data.reason === "expired") {
      return `${jobTitle} closed: apply-until date passed`;
    }
  }

  return label;
}

/** Catalog key + values for the title, mirroring buildTitle. */
function buildCopy(
  event: WebhookEvent,
  candidateName: string | null,
  jobTitle: string | null,
  data: EventPayload = {},
): NotificationCopy {
  if (event === "application.created" && candidateName) {
    return { key: "candidateApplied", values: { candidateName } };
  }
  if (event === "application.hired" && candidateName) {
    return { key: "candidateHired", values: { candidateName } };
  }
  if (event === "application.rejected" && candidateName) {
    return { key: "candidateRejected", values: { candidateName } };
  }
  if (event === "application.stage_changed" && candidateName && jobTitle) {
    return { key: "candidateMovedStageForJob", values: { candidateName, jobTitle } };
  }
  if (event === "application.stage_changed" && candidateName) {
    return { key: "candidateMovedStage", values: { candidateName } };
  }
  if (event === "candidate.created" && candidateName) {
    return { key: "candidateAdded", values: { candidateName } };
  }
  if (event === "interview.scheduled" && candidateName) {
    return { key: "interviewScheduledWith", values: { candidateName } };
  }
  if (event === "interview.canceled" && candidateName) {
    return { key: "interviewCanceledWith", values: { candidateName } };
  }
  if (event === "interview.completed" && candidateName) {
    return { key: "interviewCompletedWith", values: { candidateName } };
  }
  if (event === "interview.rescheduled" && candidateName) {
    return { key: "interviewRescheduledWith", values: { candidateName } };
  }
  if (event === "job.published" && jobTitle) {
    return { key: "jobPublishedNamed", values: { jobTitle } };
  }
  if (event === "job.closed" && jobTitle) {
    if (data.reason === "filled") {
      return { key: "jobClosedFilled", values: { jobTitle } };
    }
    if (data.reason === "expired") {
      return { key: "jobExpired", values: { jobTitle } };
    }
  }
  return { key: eventTitleKey(event) };
}

/** Per-event label key, e.g. `eventApplicationCreated`. */
function eventTitleKey(event: WebhookEvent): string {
  const camel = webhookEventLabelKey(event);
  return `event${camel.charAt(0).toUpperCase()}${camel.slice(1)}`;
}

function buildDetail(
  candidateName: string | null,
  jobTitle: string | null,
): string | null {
  if (candidateName && jobTitle) return `${jobTitle}`;
  return candidateName ?? jobTitle ?? null;
}

function buildHref(event: WebhookEvent, data: EventPayload): string | null {
  const { candidateId } = extractIds(data);
  if (candidateId) return `/dashboard/candidates/${candidateId}`;
  if (event === "job.published") {
    const job = data.job as Record<string, unknown> | undefined;
    if (job?.id) return `/dashboard/jobs/${job.id}`;
  }
  return "/dashboard/inbox";
}

async function resolveRecipients(
  workspaceId: string,
  event: WebhookEvent,
  data: EventPayload,
  actorId?: string,
): Promise<string[]> {
  const { jobId } = extractIds(data);

  let ids: string[];

  if (jobId && event !== "job.published") {
    ids = await getJobTeamMemberIds(workspaceId, jobId);
    if (ids.length === 0) {
      ids = await getWorkspaceMemberIds(workspaceId);
    }
  } else {
    ids = await getWorkspaceMemberIds(workspaceId);
  }

  // Workspace oversight: owners/admins always see every event, including
  // interview schedule/reschedule/cancel/complete changes.
  ids = [...new Set([...ids, ...(await getWorkspaceAdminIds(workspaceId))])];

  // Never notify the actor about their own action.
  if (actorId) {
    ids = ids.filter((id) => id !== actorId);
  }

  return ids;
}

/**
 * Not news for the whole team: editing a job (publishing and closing are), and
 * tagging or assigning (the new owner is told where the assignment is made).
 */
const QUIET_EVENTS: ReadonlySet<WebhookEvent> = new Set([
  "job.updated",
  "application.owner_changed",
  "candidate.tag_added",
  "candidate.tag_removed",
]);

/**
 * Create in-app notifications for a webhook event.
 * Fire-and-forget , never throws.
 */
export async function notifyInboxEvent(
  workspaceId: string,
  event: WebhookEvent,
  data: EventPayload,
  actorId?: string,
  eventId?: string,
): Promise<void> {
  if (QUIET_EVENTS.has(event)) return;
  try {
    const recipientIds = await resolveRecipients(
      workspaceId,
      event,
      data,
      actorId,
    );
    if (recipientIds.length === 0) return;

    const { candidateName, jobTitle } = extractIds(data);
    const title = buildTitle(event, candidateName, jobTitle, data);
    const body = buildDetail(candidateName, jobTitle);
    const href = buildHref(event, data);

    await createNotification({
      workspaceId,
      recipientIds,
      actorId,
      type: event,
      title,
      body: body ?? undefined,
      href: href ?? undefined,
      copy: buildCopy(event, candidateName, jobTitle, data),
      metadata: { event },
      dedupeKey: eventId ? `event:${eventId}` : undefined,
    });
  } catch (error) {
    console.error("[notify] inbox notify failed", {
      workspaceId,
      event,
      error,
    });
  }
}
