import "server-only";

import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";

import {
  applications,
  candidatePortalNotifications,
  candidates,
  db,
  jobs,
  mailMessages,
  mailThreads,
} from "@harly/db";

import {
  afterInboundCandidateMessage,
  onInboundCandidateMessage,
  type InboundCandidateMessage,
} from "@/features/candidate-messages/inbound";
import {
  candidateMessageId,
  isPortalMessageId,
  portalMessagesEnabled,
  PORTAL_MESSAGE_NOTIFICATION,
} from "@/features/candidate-messages/portal-thread";
import { normalizeMailSubject } from "@/lib/mail/canonical";
import { splitQuoted } from "@/lib/mail/quoted";
import { bareAddress } from "@/lib/mail/send-canonical-email";
import { enforcePersistentRateLimit } from "@/server/api/ratelimit";

import { previousEmails } from "./email-history";
import { asCandidateSees, portalNotificationIsVisible } from "./rejection-visibility";

export const PORTAL_MESSAGE_MAX_LENGTH = 2000;
/** How long after the visible end of an application the candidate can still write. */
const CLOSED_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const LISTED = 200;

export type PortalMessage = { id: string; mine: boolean; body: string; sentAt: string };
export type PortalConversation = {
  /** False once the application ended more than 30 days ago. */
  open: boolean;
  messages: PortalMessage[];
};

export type PortalPrincipal = { workspaceId: string; candidateId: string };

/**
 * The candidate's own application as they see it, or null: another candidate's,
 * another workspace's, a trashed record, or messages switched off.
 */
async function ownApplication(principal: PortalPrincipal, applicationId: string) {
  if (!(await portalMessagesEnabled(principal.workspaceId))) return null;
  const [stored] = await db
    .select({
      id: applications.id,
      status: applications.status,
      currentStageId: applications.currentStageId,
      updatedAt: applications.updatedAt,
      ownerId: applications.ownerId,
      jobTitle: jobs.title,
      email: candidates.email,
    })
    .from(applications)
    .innerJoin(jobs, and(eq(jobs.id, applications.jobId), isNull(jobs.deletedAt)))
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, applications.candidateId),
        eq(candidates.workspaceId, applications.workspaceId),
        isNull(candidates.deletedAt),
        isNull(candidates.anonymizedAt),
      ),
    )
    .where(
      and(
        eq(applications.id, applicationId),
        eq(applications.candidateId, principal.candidateId),
        eq(applications.workspaceId, principal.workspaceId),
      ),
    )
    .limit(1);
  if (!stored) return null;
  // Status and date decide whether they can write: a held rejection must not.
  const [seen] = await asCandidateSees(principal.workspaceId, [stored]);
  return seen ?? null;
}

function isOpen(application: { status: string; updatedAt: Date }, now = new Date()) {
  return application.status === "active" || now.getTime() - application.updatedAt.getTime() < CLOSED_WINDOW_MS;
}

/**
 * A portal thread can also hold mail that is not for the candidate: a colleague
 * answering a forwarded message, or a team email sent elsewhere. Only what they
 * wrote, or what was sent to them, is theirs.
 */
function isTheirs(
  row: { direction: string; messageId: string | null; fromEmail: string; toEmails: unknown },
  applicationId: string,
  /** Theirs now and before an email change, lowercased. */
  addresses: ReadonlySet<string>,
) {
  if (isPortalMessageId(row.messageId, applicationId)) return true;
  const is = (address: unknown) =>
    typeof address === "string" && addresses.has(bareAddress(address).toLowerCase());
  return row.direction === "inbound"
    ? is(row.fromEmail)
    : Array.isArray(row.toEmails) && row.toEmails.some(is);
}

export async function listPortalMessages(
  principal: PortalPrincipal,
  applicationId: string,
): Promise<PortalConversation | null> {
  const application = await ownApplication(principal, applicationId);
  if (!application) return null;
  const rows = await db
    .select({
      id: mailMessages.id,
      direction: mailMessages.direction,
      messageId: mailMessages.messageId,
      fromEmail: mailMessages.fromEmail,
      toEmails: mailMessages.toEmails,
      textBody: mailMessages.textBody,
      receivedAt: mailMessages.receivedAt,
    })
    .from(mailMessages)
    .innerJoin(mailThreads, eq(mailThreads.id, mailMessages.threadId))
    .where(
      and(
        eq(mailThreads.workspaceId, principal.workspaceId),
        eq(mailThreads.applicationId, applicationId),
        eq(mailThreads.candidateId, principal.candidateId),
        isNotNull(mailThreads.portalAt),
        eq(mailMessages.workspaceId, principal.workspaceId),
        eq(mailMessages.candidateId, principal.candidateId),
      ),
    )
    .orderBy(desc(mailMessages.receivedAt), desc(mailMessages.id))
    .limit(LISTED);
  const addresses = new Set([
    application.email.trim().toLowerCase(),
    ...(await previousEmails(principal.workspaceId, principal.candidateId)),
  ]);
  return {
    open: isOpen(application),
    messages: rows
      .filter((row) => isTheirs(row, applicationId, addresses))
      .reverse()
      .map((row) => ({
        id: row.id,
        mine: row.direction === "inbound",
        // Mail clients quote the earlier conversation, with names and addresses.
        body: isPortalMessageId(row.messageId, applicationId)
          ? row.textBody
          : splitQuoted(row.textBody.replace(/\r\n/g, "\n")).main.trim(),
        sentAt: row.receivedAt.toISOString(),
      })),
  };
}

export type SendPortalMessageResult =
  | { ok: true }
  | { ok: false; reason: "unavailable" | "closed" | "invalid" | "rate_limited" };

/**
 * Store a question from the candidate in their application's portal thread.
 * `clientId` names one compose: a double click or a retry stores it once.
 */
export async function sendPortalMessage(
  principal: PortalPrincipal,
  input: { applicationId: string; body: string; clientId: string; subject: string },
): Promise<SendPortalMessageResult> {
  const { workspaceId, candidateId } = principal;
  const { applicationId } = input;
  const body = input.body.replaceAll("\u0000", "").replace(/\r\n?/g, "\n").trim();
  if (!body || body.length > PORTAL_MESSAGE_MAX_LENGTH) return { ok: false, reason: "invalid" };
  const application = await ownApplication(principal, applicationId);
  if (!application) return { ok: false, reason: "unavailable" };

  const messageId = candidateMessageId(applicationId, input.clientId);
  const [stored] = await db
    .select({ id: mailMessages.id })
    .from(mailMessages)
    .where(and(eq(mailMessages.workspaceId, workspaceId), eq(mailMessages.messageId, messageId)))
    .limit(1);
  // A retry of something already stored neither costs a slot nor finds it closed.
  if (stored) return { ok: true };
  if (!isOpen(application)) return { ok: false, reason: "closed" };
  try {
    await enforcePersistentRateLimit(`portal-message:hour:${candidateId}`, { limit: 10, windowMs: HOUR_MS });
    await enforcePersistentRateLimit(`portal-message:day:${candidateId}`, { limit: 40, windowMs: 24 * HOUR_MS });
  } catch {
    return { ok: false, reason: "rate_limited" };
  }

  const inbound = await db.transaction(async (tx): Promise<InboundCandidateMessage | null> => {
    // Two first messages at once must not open two conversations.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`portal-thread:${applicationId}`}))`);
    const now = new Date();
    const [existing] = await tx
      .select({ id: mailThreads.id, subject: mailThreads.subject })
      .from(mailThreads)
      .where(
        and(
          eq(mailThreads.workspaceId, workspaceId),
          eq(mailThreads.applicationId, applicationId),
          eq(mailThreads.candidateId, candidateId),
          isNotNull(mailThreads.portalAt),
        ),
      )
      .orderBy(mailThreads.portalAt)
      .limit(1);
    const thread =
      existing ??
      (
        await tx
          .insert(mailThreads)
          .values({
            workspaceId,
            source: "provider",
            subject: input.subject,
            normalizedSubject: normalizeMailSubject(input.subject),
            participantEmail: application.email,
            candidateId,
            applicationId,
            ownerId: application.ownerId,
            portalAt: now,
            lastMessageAt: now,
          })
          .returning({ id: mailThreads.id, subject: mailThreads.subject })
      )[0]!;
    const [message] = await tx
      .insert(mailMessages)
      .values({
        workspaceId,
        threadId: thread.id,
        candidateId,
        applicationId,
        messageId,
        direction: "inbound",
        fromEmail: application.email,
        toEmails: [],
        subject: thread.subject,
        textBody: body,
        receivedAt: now,
      })
      .onConflictDoNothing({ target: [mailMessages.workspaceId, mailMessages.messageId] })
      .returning({ id: mailMessages.id });
    if (!message) return null;
    await tx
      .update(mailThreads)
      .set({
        lastMessageAt: now,
        unreadCount: sql`${mailThreads.unreadCount} + 1`,
        status: sql`case when ${mailThreads.status} = 'archived' then 'open' else ${mailThreads.status} end`,
      })
      .where(eq(mailThreads.id, thread.id));
    const received: InboundCandidateMessage = {
      workspaceId,
      candidateId,
      applicationId,
      threadId: thread.id,
      messageId: message.id,
      channel: "portal",
      receivedAt: now,
      alreadyRead: false,
    };
    await onInboundCandidateMessage(received, tx);
    return received;
  });
  if (inbound) await afterInboundCandidateMessage(inbound);
  return { ok: true };
}

/** The candidate is looking at the conversation: its "new reply" notices are read. */
export async function markPortalMessagesRead(
  principal: PortalPrincipal,
  applicationId: string,
): Promise<number> {
  const read = await db
    .update(candidatePortalNotifications)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(candidatePortalNotifications.workspaceId, principal.workspaceId),
        eq(candidatePortalNotifications.candidateId, principal.candidateId),
        eq(candidatePortalNotifications.type, PORTAL_MESSAGE_NOTIFICATION),
        sql`${candidatePortalNotifications.metadata}->>'applicationId' = ${applicationId}`,
        portalNotificationIsVisible(),
        isNull(candidatePortalNotifications.readAt),
      ),
    )
    .returning({ id: candidatePortalNotifications.id });
  return read.length;
}
