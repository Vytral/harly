import "server-only";

import { and, exists, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import {
  applications,
  candidates,
  db,
  jobs,
  jobStages,
  mailAttachments,
  mailMessages,
  mailThreads,
  mailboxes,
  member as workspaceMember,
  user,
} from "@harly/db";

import { portalMessagesEnabled } from "@/features/candidate-messages/portal-thread";
import { myApplicationSql } from "@/features/applications/mine";
import { getWorkspaceContext } from "@/features/workspaces/context";
import {
  actorHasPermission,
  candidateScopeSql,
  isUnrestrictedScope,
  jobScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { getWorkspaceInboundEmailStatus } from "@/lib/email/config";
import { getWorkspaceEmailSender } from "@/lib/email";

export type InboxSource = "mailbox";
export type InboxTransport = "imap" | "legacy-webhook" | "provider" | "smtp";
export type InboxFilter =
  | "all"
  | "needs-reply"
  | "waiting-for-me"
  | "replies"
  | "unassigned"
  | "unread"
  | "candidates"
  | "assigned"
  | "assigned-to-me"
  | "archived";

export type InboxThread = {
  id: string;
  source: InboxSource;
  transport: InboxTransport;
  subject: string;
  participantEmail: string | null;
  status: string;
  unreadCount: number;
  lastMessageAt: string;
  candidateId: string | null;
  candidateName: string | null;
  candidateAvatarUrl: string | null;
  ownerName: string | null;
  ownerId?: string | null;
  ownerImage?: string | null;
  applicationId?: string | null;
  jobId?: string | null;
  jobTitle?: string | null;
  applicationStatus?: string | null;
  applicationStageName?: string | null;
  hasInboundReply?: boolean;
  needsReply?: boolean;
  preview: string | null;
  searchText?: string | null;
  /** The candidate reads this conversation in the portal. */
  portal?: boolean;
};

export type InboxMessage = {
  id: string;
  source: InboxSource;
  fromEmail: string;
  toEmails: string[];
  subject: string;
  body: string;
  receivedAt: string;
  direction: "inbound" | "outbound";
  read: boolean;
  attachments: Array<{ id: string; filename: string; contentType: string; size: number }>;
};

export type InboxMember = { id: string; name: string; image: string | null };
export type InboxCandidate = { id: string; name: string; email: string; avatarUrl: string | null };
export type InboxApplication = { id: string; candidateId: string; jobId: string; jobTitle: string; status: string };
export type InboxMailboxStatus = {
  configured: boolean;
  enabled: boolean;
  route: "mailbox" | "webhook" | "none" | "conflict";
  provider: "resend" | "postmark" | null;
  address: string | null;
  replyDomain: string | null;
  lastSyncedAt: string | null;
  lastHealthyAt: string | null;
  lastError: string | null;
  canReply: boolean;
};

const PAGE_SIZE = 40;
/** Last page "Load more" can ask for (zero-based). */
const MAX_PAGE = 100;

export function normalizeInboxFilter(value: string | undefined): InboxFilter {
  return [
    "all",
    "needs-reply",
    "waiting-for-me",
    "replies",
    "unassigned",
    "unread",
    "candidates",
    "assigned",
    "assigned-to-me",
    "archived",
  ].includes(value as InboxFilter)
    ? (value as InboxFilter)
    : "all";
}


/**
 * Threads a restricted actor may see. A linked thread needs an in-scope
 * candidate, and its application (when it names one) must be on an in-scope
 * job. An unlinked thread (no candidate) is visible only to its owner, so an
 * unassigned thread is never exposed to a scoped role. Unrestricted actors get
 * no predicate and see every thread, as before.
 */
export function mailThreadScopeSql(actor: WorkspaceSearchActor): SQL | undefined {
  if (isUnrestrictedScope(actor.scope)) return undefined;
  const scopedJob = jobScopeSql(actor);
  const applicationInScope = sql`exists (select 1 from ${applications} inner join ${jobs} on ${jobs.id} = ${applications.jobId} where ${applications.id} = ${mailThreads.applicationId} and ${applications.workspaceId} = ${actor.workspaceId} and ${jobs.workspaceId} = ${actor.workspaceId} and ${jobs.deletedAt} is null and ${scopedJob})`;
  return or(
    and(
      isNotNull(mailThreads.candidateId),
      candidateScopeSql(actor, mailThreads.candidateId),
      or(isNull(mailThreads.applicationId), applicationInScope),
    ),
    and(isNull(mailThreads.candidateId), eq(mailThreads.ownerId, actor.userId)),
  );
}

/**
 * The status/filter predicates behind each Inbox tab. Shared with the MCP
 * inbox tools so a tab and its tool always agree on what a filter means.
 * Expects the candidate join (`candidates`) to be present in the query.
 */
export function inboxFilterConditions(filter: InboxFilter, currentUserId: string): Array<SQL | undefined> {
  return [
    filter === "archived"
      ? eq(mailThreads.status, "archived")
      : filter === "unassigned"
        ? and(eq(mailThreads.status, "open"), isNull(candidates.id))
        : eq(mailThreads.status, "open"),
    filter === "unread" ? sql`${mailThreads.unreadCount} > 0` : undefined,
    filter === "candidates" ? isNotNull(candidates.id) : undefined,
    filter === "assigned" || filter === "assigned-to-me" ? isNotNull(mailThreads.ownerId) : undefined,
    filter === "assigned-to-me" ? eq(mailThreads.ownerId, currentUserId) : undefined,
    filter === "replies"
      ? sql`exists (select 1 from mail_messages reply where reply.thread_id = ${mailThreads.id} and reply.direction = 'inbound')`
      : undefined,
    filter === "needs-reply" || filter === "waiting-for-me" ? lastMessageInboundSql() : undefined,
    filter === "waiting-for-me" ? waitingOnMeSql(currentUserId) : undefined,
  ];
}

const lastMessageInboundSql = (): SQL => sql`(
  select mm.direction from mail_messages mm
  where mm.thread_id = ${mailThreads.id}
  order by mm.received_at desc limit 1
) = 'inbound'`;

/**
 * A candidate's conversation that is mine to answer: assigned to me, or
 * unassigned and about an active application that is mine.
 */
function waitingOnMeSql(userId: string): SQL {
  const mine = exists(
    db
      .select({ id: applications.id })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, mailThreads.workspaceId),
          eq(applications.candidateId, mailThreads.candidateId),
          eq(applications.status, "active"),
          or(isNull(mailThreads.applicationId), eq(applications.id, mailThreads.applicationId)),
          myApplicationSql({ workspaceId: applications.workspaceId, userId }),
        ),
      ),
  );
  return and(
    isNotNull(candidates.id),
    isNull(candidates.anonymizedAt),
    or(eq(mailThreads.ownerId, userId), and(isNull(mailThreads.ownerId), mine)),
  )!;
}

export async function countWaitingThreads(
  actor: WorkspaceSearchActor,
  database: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0] = db,
): Promise<number> {
  if (!actorHasPermission(actor, "candidates:view")) return 0;
  const [row] = await database
    .select({ value: sql<number>`count(*)::int` })
    .from(mailThreads)
    .leftJoin(candidates, and(eq(candidates.id, mailThreads.candidateId), eq(candidates.workspaceId, actor.workspaceId), isNull(candidates.deletedAt)))
    .where(
      and(
        eq(mailThreads.workspaceId, actor.workspaceId),
        ...inboxFilterConditions("waiting-for-me", actor.userId),
        mailThreadScopeSql(actor),
      ),
    );
  return row?.value ?? 0;
}

export async function getInboxData(input: {
  filter?: string;
  page?: number;
  threadId?: string;
} = {}): Promise<{
  threads: InboxThread[];
  messages: Record<string, InboxMessage[]>;
  hasMore: boolean;
  members: InboxMember[];
  candidates: InboxCandidate[];
  applications: InboxApplication[];
  mailboxStatus: InboxMailboxStatus;
  currentUserId: string;
}> {
  const { organization, user: currentUser } = await getWorkspaceContext();
  const actor = await resolveSearchActor();
  const threadScope = mailThreadScopeSql(actor);
  const filter = normalizeInboxFilter(input.filter);
  const requestedPage = Number.isFinite(input.page) ? Math.floor(input.page as number) : 0;
  const page = Math.min(MAX_PAGE, Math.max(0, requestedPage));
  // `page` is the number of the last loaded page in the client. Return all
  // pages up to it so "Load more" appends from the user's perspective instead
  // of replacing the current list with only the next slice.
  const visible = (page + 1) * PAGE_SIZE;
  const limit = visible + 1;
  const activeCandidateLink = or(
    isNull(mailThreads.candidateId),
    isNotNull(candidates.id),
  );
  const threadWhere = and(
    eq(mailThreads.workspaceId, organization.id),
    activeCandidateLink,
    ...inboxFilterConditions(filter, currentUser.id),
  );

  const [threadRows, memberRows, candidateRows, applicationRows, mailboxRows, inboundStatus, sender, portalMessages] = await Promise.all([
    db
      .select({
        id: mailThreads.id,
        transport: mailThreads.source,
        portalAt: mailThreads.portalAt,
        subject: mailThreads.subject,
        participantEmail: mailThreads.participantEmail,
        status: mailThreads.status,
        unreadCount: mailThreads.unreadCount,
        lastMessageAt: mailThreads.lastMessageAt,
        activeCandidateId: candidates.id,
        candidateFirstName: candidates.firstName,
        candidateLastName: candidates.lastName,
        candidateAvatarUrl: candidates.avatarUrl,
        ownerId: mailThreads.ownerId,
        ownerName: user.name,
        ownerImage: user.image,
        applicationId: mailThreads.applicationId,
        jobId: jobs.id,
        jobTitle: jobs.title,
        applicationStatus: applications.status,
        applicationStageName: jobStages.name,
        hasInboundReply: sql<boolean>`exists (select 1 from mail_messages reply where reply.thread_id = ${mailThreads.id} and reply.direction = 'inbound')`,
        needsReply: sql<boolean>`(
          select mm.direction from mail_messages mm
          where mm.thread_id = ${mailThreads.id}
          order by mm.received_at desc limit 1
        ) = 'inbound'`,
        preview: sql<string | null>`(
          select mm.text_body from mail_messages mm
          where mm.thread_id = ${mailThreads.id}
          order by mm.received_at desc limit 1
        )`,
        searchText: sql<string | null>`(
          select string_agg(mm.text_body, ' ' order by mm.received_at desc)
          from mail_messages mm
          where mm.thread_id = ${mailThreads.id}
        )`,
      })
      .from(mailThreads)
      .leftJoin(candidates, and(eq(candidates.id, mailThreads.candidateId), eq(candidates.workspaceId, organization.id), isNull(candidates.deletedAt)))
      .leftJoin(workspaceMember, and(eq(workspaceMember.userId, mailThreads.ownerId), eq(workspaceMember.organizationId, organization.id)))
      .leftJoin(user, eq(user.id, workspaceMember.userId))
      .leftJoin(
        applications,
        and(
          eq(applications.id, mailThreads.applicationId),
          eq(applications.workspaceId, organization.id),
          eq(applications.candidateId, candidates.id),
        ),
      )
      .leftJoin(jobs, and(eq(jobs.id, applications.jobId), eq(jobs.workspaceId, organization.id), isNull(jobs.deletedAt)))
      .leftJoin(jobStages, and(eq(jobStages.id, applications.currentStageId), eq(jobStages.workspaceId, organization.id)))
      .where(
        and(
          threadScope,
          input.threadId
            ? or(threadWhere, and(eq(mailThreads.workspaceId, organization.id), eq(mailThreads.id, input.threadId), activeCandidateLink))
            : threadWhere,
        ),
      )
      .orderBy(desc(mailThreads.lastMessageAt))
      .limit(limit),
    db
      .select({ id: user.id, name: user.name, image: user.image })
      .from(workspaceMember)
      .innerJoin(user, eq(user.id, workspaceMember.userId))
      .where(eq(workspaceMember.organizationId, organization.id))
      .orderBy(user.name),
    db
      .select({ id: candidates.id, firstName: candidates.firstName, lastName: candidates.lastName, email: candidates.email, avatarUrl: candidates.avatarUrl })
      .from(candidates)
      .where(and(eq(candidates.workspaceId, organization.id), isNull(candidates.deletedAt), candidateScopeSql(actor, candidates.id)))
      .orderBy(candidates.lastName, candidates.firstName),
    db
      .select({ id: applications.id, candidateId: applications.candidateId, jobId: applications.jobId, jobTitle: jobs.title, status: applications.status })
      .from(applications)
      .innerJoin(jobs, and(eq(jobs.id, applications.jobId), eq(jobs.workspaceId, organization.id), isNull(jobs.deletedAt), jobScopeSql(actor)))
      .innerJoin(candidates, and(eq(candidates.id, applications.candidateId), eq(candidates.workspaceId, organization.id), isNull(candidates.deletedAt)))
      .where(eq(applications.workspaceId, organization.id))
      .orderBy(jobs.title),
    db
      .select({ configured: sql<boolean>`true`, enabled: mailboxes.enabled, address: mailboxes.address, lastSyncedAt: mailboxes.lastSyncedAt, lastHealthyAt: mailboxes.lastHealthyAt, lastError: mailboxes.lastError })
      .from(mailboxes)
      .where(eq(mailboxes.workspaceId, organization.id))
      .limit(1),
    getWorkspaceInboundEmailStatus(organization.id),
    getWorkspaceEmailSender(organization.id),
    portalMessagesEnabled(organization.id),
  ]);

  const hasMore = page < MAX_PAGE && threadRows.length > visible;
  const threads: InboxThread[] = threadRows.slice(0, visible).map((row) => ({
    id: row.id,
    source: "mailbox",
    transport: row.transport,
    portal: portalMessages && Boolean(row.portalAt && row.activeCandidateId),
    subject: row.subject,
    participantEmail: row.participantEmail,
    status: row.status,
    unreadCount: row.unreadCount,
    lastMessageAt: row.lastMessageAt.toISOString(),
    candidateId: row.activeCandidateId,
    candidateName: row.candidateFirstName
      ? `${row.candidateFirstName} ${row.candidateLastName}`.trim()
      : null,
    candidateAvatarUrl: row.candidateAvatarUrl,
    ownerId: row.ownerId,
    ownerName: row.ownerName,
    ownerImage: row.ownerImage,
    // A thread may retain a historical application link after its job enters
    // the trash. Keep the conversation visible, but do not expose the stale
    // requisition/application association in Inbox.
    applicationId: row.activeCandidateId && row.jobId ? row.applicationId : null,
    jobId: row.activeCandidateId && row.jobId ? row.jobId : null,
    jobTitle: row.activeCandidateId && row.jobId ? row.jobTitle : null,
    applicationStatus: row.activeCandidateId && row.jobId ? row.applicationStatus : null,
    applicationStageName: row.activeCandidateId && row.jobId ? row.applicationStageName : null,
    hasInboundReply: Boolean(row.hasInboundReply),
    needsReply: Boolean(row.needsReply),
    preview: row.preview,
    searchText: row.searchText,
  }));

  // With no explicit ?thread, preload the most recent conversation (threads are
  // ordered by lastMessageAt desc) so the reader opens on it instead of an
  // empty "pick a conversation" pane.
  const selectedThread = input.threadId
    ? threads.find((thread) => thread.id === input.threadId)
    : threads[0];
  const selectedMessages = selectedThread
    ? await db
        .select()
        .from(mailMessages)
        .where(and(eq(mailMessages.workspaceId, organization.id), eq(mailMessages.threadId, selectedThread.id)))
        .orderBy(desc(mailMessages.receivedAt))
    : [];
  const attachmentRows = selectedMessages.length
    ? await db
        .select({
          id: mailAttachments.id,
          messageId: mailAttachments.messageId,
          filename: mailAttachments.filename,
          contentType: mailAttachments.contentType,
          size: mailAttachments.size,
        })
        .from(mailAttachments)
        .where(and(
          eq(mailAttachments.workspaceId, organization.id),
          inArray(mailAttachments.messageId, selectedMessages.map((message) => message.id)),
        ))
    : [];
  const attachmentsByMessage = new Map<string, typeof attachmentRows>();
  for (const attachment of attachmentRows) {
    const list = attachmentsByMessage.get(attachment.messageId) ?? [];
    list.push(attachment);
    attachmentsByMessage.set(attachment.messageId, list);
  }

  const messages: Record<string, InboxMessage[]> = {};
  if (selectedThread) {
    messages[selectedThread.id] = selectedMessages.map((message) => ({
      id: message.id,
      source: "mailbox",
      fromEmail: message.fromEmail,
      toEmails: Array.isArray(message.toEmails)
        ? message.toEmails.filter((item): item is string => typeof item === "string")
        : [],
      subject: message.subject,
      body: message.textBody,
      receivedAt: message.receivedAt.toISOString(),
      direction: message.direction,
      read: message.readAt !== null,
      attachments: attachmentsByMessage.get(message.id) ?? [],
    }));
  }

  const mailbox = mailboxRows[0];
  const mailboxEnabled = Boolean(mailbox?.enabled);
  const hasOutboundSender = sender !== null;
  const canReply = mailboxEnabled || hasOutboundSender;
  const webhookConfigured = Boolean(
    inboundStatus.provider &&
      inboundStatus.replyDomain &&
      inboundStatus.hasWebhookSecret &&
      inboundStatus.encryptionReady &&
      (inboundStatus.provider !== "resend" || inboundStatus.hasResendApiKey),
  );
  const webhookEnabled = inboundStatus.enabled && webhookConfigured;
  const route = mailboxEnabled && webhookEnabled
    ? "conflict"
    : mailboxEnabled
      ? "mailbox"
      : webhookEnabled
        ? "webhook"
        : mailbox
          ? "mailbox"
          : inboundStatus.provider || inboundStatus.hasWebhookSecret
            ? "webhook"
            : "none";

  return {
    threads,
    messages,
    hasMore,
    members: memberRows,
    candidates: candidateRows.map((row) => ({
      id: row.id,
      name: `${row.firstName} ${row.lastName}`.trim(),
      email: row.email,
      avatarUrl: row.avatarUrl,
    })),
    applications: applicationRows,
    mailboxStatus: mailbox
      ? {
          configured: true,
          enabled: route === "mailbox"
            ? mailboxEnabled
            : route === "webhook"
              ? webhookEnabled
              : false,
          route,
          provider: inboundStatus.provider,
          address: mailbox.address,
          replyDomain: inboundStatus.replyDomain,
          lastSyncedAt: mailbox.lastSyncedAt?.toISOString() ?? null,
          lastHealthyAt: mailbox.lastHealthyAt?.toISOString() ?? null,
          lastError: mailbox.lastError,
          canReply,
        }
      : {
          configured: webhookConfigured,
          enabled: webhookEnabled,
          route,
          provider: inboundStatus.provider,
          address: null,
          replyDomain: inboundStatus.replyDomain,
          lastSyncedAt: null,
          lastHealthyAt: null,
          lastError: null,
          canReply,
        },
    currentUserId: currentUser.id,
  };
}

export async function getUnreadInboxThreadCount(): Promise<number> {
  const { organization } = await getWorkspaceContext();
  const actor = await resolveSearchActor();
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(mailThreads)
    .leftJoin(candidates, and(eq(candidates.id, mailThreads.candidateId), eq(candidates.workspaceId, organization.id), isNull(candidates.deletedAt)))
    .where(
      and(
        eq(mailThreads.workspaceId, organization.id),
        or(isNull(mailThreads.candidateId), isNotNull(candidates.id)),
        eq(mailThreads.status, "open"),
        sql`${mailThreads.unreadCount} > 0`,
        mailThreadScopeSql(actor),
      ),
    );
  return row?.count ?? 0;
}
