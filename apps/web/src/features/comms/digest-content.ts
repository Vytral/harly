import "server-only";

import { and, desc, eq, inArray } from "drizzle-orm";

import {
  applications,
  candidateNotes,
  candidates,
  db,
  jobHiringTeam,
  jobs,
  member,
  notificationPreferences,
  notifications,
  organization,
  subscriptions,
  teamEmailQueue,
  user,
  workspaceSettings,
  type TeamEmailQueueRow,
} from "@harly/db";

import { visibleRecords, type ActiveMember } from "./audience";
import { mailboxKey } from "./decide";
import type { NotificationCategory } from "./kinds";
import type { CategoryPreferences } from "./settings";

const MAX_LINES = 50;
const CHUNK = 5_000;

/** Categories that name the reader; muting does not silence them. */
const NEEDS_YOU: ReadonlySet<NotificationCategory> = new Set([
  "mentions",
  "assigned",
  "feedback",
  "approvals",
]);

export type DigestSection = "needsYou" | "jobs" | "following" | "other";
const SECTION_ORDER: DigestSection[] = ["needsYou", "jobs", "following", "other"];

export type DigestLine = {
  section: DigestSection;
  type: string;
  /** Present when the line is about someone; the name only when it may be shown. */
  candidate?: { name: string | null };
  job: string | null;
  actor: string | null;
  path: string;
  count: number;
};

export type DigestContent = {
  to: string;
  locale: string | null;
  workspaceName: string;
  lines: DigestLine[];
  /** Lines beyond the ones listed. */
  more: number;
};

async function chunked<T>(ids: readonly string[], read: (part: string[]) => Promise<T[]>) {
  const rows: T[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) rows.push(...(await read(ids.slice(i, i + CHUNK))));
  return rows;
}

const unique = (values: readonly (string | null | undefined)[]) => [
  ...new Set(values.filter((value): value is string => Boolean(value))),
];

/**
 * What a claimed digest may still say, judged against today: the member, their
 * access to every record, and the records themselves. Null when there is
 * nothing left to tell, so nothing is sent.
 */
export async function digestContent(
  input: { workspaceId: string; outboxId: string; userId: string },
  database: typeof db = db,
): Promise<DigestContent | null> {
  const { workspaceId, userId } = input;
  const [recipient] = await database
    .select({
      userId: member.userId,
      role: member.role,
      email: user.email,
      locale: user.preferredEmailLocale,
      workspaceName: organization.name,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(
      and(
        eq(member.organizationId, workspaceId),
        eq(member.userId, userId),
        eq(member.status, "active"),
      ),
    )
    .limit(1);
  if (!recipient) return null;

  const queued = await database
    .select()
    .from(teamEmailQueue)
    .where(
      and(
        eq(teamEmailQueue.outboxId, input.outboxId),
        eq(teamEmailQueue.workspaceId, workspaceId),
        eq(teamEmailQueue.userId, userId),
      ),
    )
    .orderBy(desc(teamEmailQueue.id));
  if (queued.length === 0) return null;

  const [settings] = await database
    .select({
      teamDefaults: workspaceSettings.teamNotificationDefaults,
      masked: workspaceSettings.aiResumeAnonymization,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  const [own] = await database
    .select({ categories: notificationPreferences.categories })
    .from(notificationPreferences)
    .where(
      and(
        eq(notificationPreferences.workspaceId, workspaceId),
        eq(notificationPreferences.userId, userId),
      ),
    )
    .limit(1);
  const chosen = (category: NotificationCategory) =>
    (own?.categories as CategoryPreferences | undefined)?.[category]?.email ??
    (settings?.teamDefaults as CategoryPreferences | null | undefined)?.[category]?.email;

  const candidateIds = unique(queued.map((row) => row.candidateId));
  const people = new Map(
    (
      await chunked(candidateIds, (ids) =>
        database
          .select({
            id: candidates.id,
            firstName: candidates.firstName,
            lastName: candidates.lastName,
            email: candidates.email,
            deletedAt: candidates.deletedAt,
            anonymizedAt: candidates.anonymizedAt,
          })
          .from(candidates)
          .where(and(eq(candidates.workspaceId, workspaceId), inArray(candidates.id, ids))),
      )
    )
      .filter((row) => !row.deletedAt && !row.anonymizedAt)
      .map((row) => [row.id, row]),
  );
  // The reader never hears about their own application.
  const me = mailboxKey(recipient.email);
  const mine = new Set(
    [...people.values()].filter((row) => mailboxKey(row.email) === me).map((row) => row.id),
  );
  const appliedWith = await chunked(candidateIds, (ids) =>
    database
      .select({ candidateId: applications.candidateId, snapshot: applications.snapshot })
      .from(applications)
      .where(and(eq(applications.workspaceId, workspaceId), inArray(applications.candidateId, ids))),
  );
  for (const row of appliedWith) {
    const email = (row.snapshot as { email?: unknown } | null)?.email;
    if (typeof email === "string" && mailboxKey(email) === me) mine.add(row.candidateId);
  }

  const reader: ActiveMember = recipient;
  const jobIds = unique(queued.map((row) => row.jobId));
  const seeCandidates = new Set<string>();
  const seeApplicationJobs = new Set<string>();
  const seeJobs = new Set<string>();
  for (let i = 0; i === 0 || i < candidateIds.length; i += CHUNK) {
    const visibility = await visibleRecords(
      {
        workspaceId,
        members: [reader],
        candidateIds: candidateIds.slice(i, i + CHUNK),
        jobIds: i === 0 ? jobIds : [],
        applicationJobIds: i === 0 ? jobIds : [],
      },
      database,
    );
    for (const id of visibility.candidates.keys()) seeCandidates.add(id);
    for (const id of visibility.jobs.keys()) seeJobs.add(id);
    for (const id of visibility.applicationJobs.keys()) seeApplicationJobs.add(id);
  }

  const follows = await database
    .select({
      jobId: subscriptions.jobId,
      candidateId: subscriptions.candidateId,
      state: subscriptions.state,
    })
    .from(subscriptions)
    .where(and(eq(subscriptions.workspaceId, workspaceId), eq(subscriptions.userId, userId)));
  const followState = (row: TeamEmailQueueRow) =>
    follows.find((f) => f.candidateId && f.candidateId === row.candidateId)?.state ??
    follows.find((f) => f.jobId && f.jobId === row.jobId)?.state;
  const onTeam = new Set(
    (
      await database
        .select({ jobId: jobHiringTeam.jobId })
        .from(jobHiringTeam)
        .where(
          and(eq(jobHiringTeam.workspaceId, workspaceId), eq(jobHiringTeam.userId, userId)),
        )
    ).map((row) => row.jobId),
  );

  // A mention already read in the app, or whose note is gone, is not news.
  const mentions = queued.filter((row) => row.type === "note.mentioned");
  const read = new Set(
    (
      await chunked(
        mentions.map((row) => row.dedupeKey),
        (keys) =>
          database
            .select({ key: notifications.dedupeKey, readAt: notifications.readAt })
            .from(notifications)
            .where(
              and(
                eq(notifications.workspaceId, workspaceId),
                eq(notifications.userId, userId),
                inArray(notifications.dedupeKey, keys),
              ),
            ),
      )
    ).flatMap((row) => (row.readAt ? [row.key] : [])),
  );
  const notes = new Set(
    (
      await chunked(unique(mentions.map((row) => text(row, "noteId"))), (ids) =>
        database
          .select({ id: candidateNotes.id })
          .from(candidateNotes)
          .where(and(eq(candidateNotes.workspaceId, workspaceId), inArray(candidateNotes.id, ids))),
      )
    ).map((row) => row.id),
  );

  const isAdmin = recipient.role === "owner" || recipient.role === "admin";
  const allowed = queued.filter((row) => {
    const category = row.category as NotificationCategory;
    if (chosen(category) === "off") return false;
    if (!NEEDS_YOU.has(category) && category !== "delivery_privacy" && followState(row) === "muted") {
      return false;
    }
    if (row.type === "privacy.request" && !isAdmin) return false;
    if (row.type === "note.mentioned") {
      const noteId = text(row, "noteId");
      if (read.has(row.dedupeKey) || (noteId && !notes.has(noteId))) return false;
    }
    if (row.candidateId) {
      if (!people.has(row.candidateId) || mine.has(row.candidateId)) return false;
      if (!seeCandidates.has(row.candidateId)) return false;
      return !row.jobId || seeApplicationJobs.has(row.jobId);
    }
    return !row.jobId || seeJobs.has(row.jobId);
  });
  if (allowed.length === 0) return null;

  // Newest first, one line per thing that happened to the same record.
  const grouped = new Map<string, { row: TeamEmailQueueRow; count: number }>();
  for (const row of allowed) {
    const key = [row.type, row.candidateId, row.jobId, row.candidateId ? "" : row.id].join(":");
    const line = grouped.get(key);
    if (line) line.count += 1;
    else grouped.set(key, { row, count: 1 });
  }
  const sectionOf = (row: TeamEmailQueueRow): DigestSection => {
    if (NEEDS_YOU.has(row.category as NotificationCategory)) return "needsYou";
    if (followState(row) === "following" && !(row.jobId && onTeam.has(row.jobId))) {
      return "following";
    }
    return row.jobId ? "jobs" : "other";
  };
  const sorted = [...grouped.values()]
    .map((line) => ({ ...line, section: sectionOf(line.row) }))
    .sort((a, b) => SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section));
  const listed = sorted.slice(0, MAX_LINES);

  const titles = new Map(
    (
      await chunked(unique(listed.map((line) => line.row.jobId)), (ids) =>
        database
          .select({ id: jobs.id, title: jobs.title })
          .from(jobs)
          .where(and(eq(jobs.workspaceId, workspaceId), inArray(jobs.id, ids))),
      )
    ).map((row) => [row.id, row.title]),
  );
  const actorIds = unique(listed.map((line) => text(line.row, "actorId")));
  const actors = new Map(
    actorIds.length
      ? (
          await database
            .select({ id: user.id, name: user.name })
            .from(user)
            .innerJoin(
              member,
              and(eq(member.userId, user.id), eq(member.organizationId, workspaceId)),
            )
            .where(inArray(user.id, actorIds))
        ).map((row) => [row.id, row.name])
      : [],
  );

  return {
    to: recipient.email,
    locale: recipient.locale,
    workspaceName: recipient.workspaceName,
    more: sorted.length - listed.length,
    lines: listed.map(({ row, count, section }) => {
      const person = row.candidateId ? people.get(row.candidateId) : undefined;
      return {
        section,
        type: row.type,
        ...(person
          ? {
              candidate: {
                // Review without names applies to the inbox too.
                name: settings?.masked ? null : `${person.firstName} ${person.lastName}`.trim(),
              },
            }
          : {}),
        job: (row.jobId && titles.get(row.jobId)) || null,
        actor: actors.get(text(row, "actorId") ?? "") ?? null,
        path: row.type === "feedback.requested_many"
          ? "/dashboard/tasks/feedback"
          : row.type === "integration.needs_reconnect"
          ? "/settings/integrations"
          : person
          ? `/dashboard/candidates/${person.id}${row.applicationId ? `?application=${row.applicationId}` : ""}`
          : row.jobId
            ? `/dashboard/jobs/${row.jobId}`
            : "/dashboard",
        count,
      };
    }),
  };
}

function text(row: TeamEmailQueueRow, key: string): string | null {
  const value = row.params[key];
  return typeof value === "string" ? value : null;
}
