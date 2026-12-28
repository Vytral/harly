import "server-only";

import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";

import {
  candidates,
  db,
  jobStages,
  mailThreads,
  tasks,
  workspaceSettings,
} from "@harly/db";

import {
  WEBHOOK_EVENT_LABELS,
  webhookEventLabelKey,
  type WebhookEvent,
} from "@/server/webhooks/events";
import type { NotificationCopy } from "@/features/notifications/copy";
import { kindForType } from "@/features/comms/kinds";
import type { CommsEvent } from "@/features/comms/decide";
import { notify } from "@/features/comms/notify";
import { createLogger } from "@/lib/logger";

const log = createLogger("notify-inbox");

// ---------------------------------------------------------------------------
// Audiences. `notify()` drops whoever may not see the record from each of them.
// ---------------------------------------------------------------------------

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
    const ownerId = params.threadId
      ? await getThreadOwnerId(params.workspaceId, params.threadId)
      : null;
    await notify({
      workspaceId: params.workspaceId,
      actorUserId: null,
      surface: "system",
      event: {
        kind: "team",
        type: "candidate.reply",
        candidateId: params.candidateId ?? undefined,
        jobId: params.jobId ?? undefined,
        audience: ownerId ? { also: [ownerId] } : undefined,
      },
      notificationType: "email.received",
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
      dedupeKey: `email:${params.messageId ?? randomUUID()}`,
    });
  } catch (error) {
    log.error({ workspaceId: params.workspaceId, error }, "inbound email notify failed");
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
    await notify({
      workspaceId: params.workspaceId,
      actorUserId: null,
      surface: "system",
      event: { kind: "team", type: "system", candidateId: params.candidateId },
      notificationType: "privacy.request",
      title: `${params.candidateName} asked to erase their data`,
      body: "Review the request on the candidate's profile.",
      href: `/dashboard/candidates/${params.candidateId}`,
      metadata: { candidateId: params.candidateId, requestId: params.requestId },
      copy: { key: "privacyRequestReceived", values: { candidateName: params.candidateName } },
      dedupeKey: `privacy-request:${params.requestId}`,
    });
  } catch (error) {
    log.error({ workspaceId: params.workspaceId, error }, "privacy request notify failed");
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
    // The notice quotes the address, so it is about whoever's address it is.
    const [candidate] = params.recipientEmail
      ? await db
          .select({ id: candidates.id })
          .from(candidates)
          .where(
            and(
              eq(candidates.workspaceId, params.workspaceId),
              sql`lower(${candidates.email}) = ${params.recipientEmail.trim().toLowerCase()}`,
            ),
          )
          .orderBy(sql`${candidates.deletedAt} is not null`)
          .limit(1)
      : [];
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
    await notify({
      workspaceId: params.workspaceId,
      // The sender is told too, so nobody is excluded as the actor.
      actorUserId: null,
      surface: "system",
      event: {
        kind: "team",
        type: "system",
        candidateId: candidate?.id,
        audience: params.actorId ? { also: [params.actorId] } : undefined,
      },
      notificationType: `email.${params.problem}`,
      title: titles[params.problem],
      body: params.detail,
      href: "/settings/email/log",
      metadata: { outboxId: params.outboxId, problem: params.problem },
      copy: { key: copyKeys[params.problem], values: { recipient } },
      dedupeKey: `email-${params.problem}:${params.outboxId}`,
    });
  } catch (error) {
    log.error({ workspaceId: params.workspaceId, error }, "email delivery problem notify failed");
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

const idOf = (value: unknown): string | undefined =>
  typeof value === "string" && value ? value : undefined;

/**
 * The records an event is about, for the access and own-application checks.
 * Wider than `extractIds`, which only feeds the text and the link.
 */
async function subjectOf(workspaceId: string, data: EventPayload) {
  const parts = ["application", "candidate", "job", "interview", "offer", "scorecard", "referral", "task"]
    .map((key) => [key, data[key] as Record<string, unknown> | undefined] as const);
  const first = (field: string, own: string) =>
    idOf(data[field]) ??
    parts.map(([key, part]) => idOf(key === own ? part?.id : part?.[field])).find(Boolean);
  const subject = {
    applicationId: first("applicationId", "application"),
    candidateId: first("candidateId", "candidate"),
    jobId: first("jobId", "job"),
  };
  // Some task events carry the task's id alone.
  const taskId = idOf((data.task as Record<string, unknown> | undefined)?.id);
  if (taskId && !subject.applicationId && !subject.candidateId && !subject.jobId) {
    const [task] = await db
      .select({
        applicationId: tasks.applicationId,
        candidateId: tasks.candidateId,
        jobId: tasks.jobId,
      })
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.workspaceId, workspaceId)))
      .limit(1);
    return {
      applicationId: task?.applicationId ?? undefined,
      candidateId: task?.candidateId ?? undefined,
      jobId: task?.jobId ?? undefined,
    };
  }
  return subject;
}

/**
 * Not news for the whole team: editing a job (publishing and closing are), and
 * tagging or assigning (the new owner is told where the assignment is made).
 */
const QUIET_EVENTS: ReadonlySet<WebhookEvent> = new Set([
  "job.updated",
  // The team hears of invitations through its own notices.
  "interview_invitation.booked",
  "interview_invitation.created",
  "interview_invitation.expired",
  "interview_invitation.times_needed",
  "application.owner_changed",
  "candidate.tag_added",
  "candidate.tag_removed",
  // A new version of the scoring criteria is news for integrations.
  "criteria.published",
  // Nor is a verdict review.
  "evaluation.reviewed",
  // A finished re-evaluation is followed on the job page.
  "evaluation_run.completed",
]);

/**
 * Who a webhook event is news for. The move preview asks `decide()` the same
 * question, so it names the people who will really be notified.
 */
export function inboxTeamEvent(
  event: WebhookEvent,
  subject: Awaited<ReturnType<typeof subjectOf>>,
  /** The stage entered, so its team rule applies. */
  stageId?: string,
): Extract<CommsEvent, { kind: "team" }> {
  return {
    ...(stageId ? { stageId } : {}),
    kind: "team",
    type: kindForType(event) ?? "application.progress",
    ...subject,
    // The job's team, or everyone without one, and always owners and admins.
    audience: { admins: true, everyone: event === "job.published" },
  };
}

/** The stage has a team rule, in a workspace that reviews without names. */
async function namesAreHidden(workspaceId: string, stageId: string): Promise<boolean> {
  const [row] = await db
    .select({ notice: jobStages.teamNotice, masked: workspaceSettings.aiResumeAnonymization })
    .from(jobStages)
    .innerJoin(workspaceSettings, eq(workspaceSettings.organizationId, jobStages.workspaceId))
    .where(and(eq(jobStages.id, stageId), eq(jobStages.workspaceId, workspaceId)))
    .limit(1);
  return Boolean(row?.masked && row.notice);
}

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
    const stageId =
      event === "application.stage_changed" ? idOf(data.toStageId) : undefined;
    const ids = extractIds(data);
    const { jobTitle } = ids;
    // A rule reaches people on purpose: with review without names on, its
    // notice names nobody.
    const candidateName =
      stageId && (await namesAreHidden(workspaceId, stageId)) ? null : ids.candidateName;
    const body = buildDetail(candidateName, jobTitle);

    await notify({
      workspaceId,
      actorUserId: actorId ?? null,
      surface: "system",
      event: inboxTeamEvent(event, await subjectOf(workspaceId, data), stageId),
      notificationType: event,
      title: buildTitle(event, candidateName, jobTitle, data),
      body,
      href: buildHref(event, data) ?? "/dashboard/inbox",
      copy: buildCopy(event, candidateName, jobTitle, data),
      metadata: { event },
      dedupeKey: `event:${eventId ?? randomUUID()}`,
    });
  } catch (error) {
    log.error({ workspaceId, event, error }, "inbox notify failed");
  }
}
