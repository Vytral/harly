import "server-only";

import { and, eq } from "drizzle-orm";

import { db, jobHiringTeam, offers } from "@harly/db";

import type { NotificationCopy } from "@/features/notifications/copy";
import { createNotification } from "@/server/notify/inbox";

type Database = typeof db;
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * The people who follow an offer: the recruiter who wrote it and the job's
 * hiring team. The actor is left out because they caused the event.
 */
export async function resolveOfferFollowers(
  database: Database | Tx,
  input: {
    workspaceId: string;
    jobId: string;
    createdById: string | null;
    excludeUserId?: string | null;
  },
): Promise<string[]> {
  const team = await database
    .select({ userId: jobHiringTeam.userId })
    .from(jobHiringTeam)
    .where(
      and(
        eq(jobHiringTeam.workspaceId, input.workspaceId),
        eq(jobHiringTeam.jobId, input.jobId),
      ),
    );
  const ids = new Set(team.map((row) => row.userId));
  if (input.createdById) ids.add(input.createdById);
  if (input.excludeUserId) ids.delete(input.excludeUserId);
  return [...ids];
}

/** Notify the followers of an offer about something that happened to it. */
export async function notifyOfferFollowers(input: {
  database?: Database | Tx;
  workspaceId: string;
  offer: { id: string; jobId: string; candidateId: string; createdById: string | null };
  actorId?: string | null;
  type: string;
  title: string;
  body?: string;
  copy: NotificationCopy;
  /** Makes the notification idempotent across retries. */
  dedupeKey?: string;
  recipientIds?: string[];
}): Promise<void> {
  const database = input.database ?? db;
  const recipientIds =
    input.recipientIds ??
    (await resolveOfferFollowers(database, {
      workspaceId: input.workspaceId,
      jobId: input.offer.jobId,
      createdById: input.offer.createdById,
      excludeUserId: input.actorId,
    }));
  await createNotification({
    database: database as Database,
    workspaceId: input.workspaceId,
    recipientIds,
    actorId: input.actorId ?? undefined,
    type: input.type,
    title: input.title,
    body: input.body,
    href: `/dashboard/candidates/${input.offer.candidateId}`,
    metadata: { offerId: input.offer.id },
    copy: input.copy,
    dedupeKey: input.dedupeKey,
  });
}

/** Offer row fields most notifications need. */
export async function loadOfferFollowerContext(
  workspaceId: string,
  offerId: string,
) {
  const [offer] = await db
    .select({
      id: offers.id,
      jobId: offers.jobId,
      candidateId: offers.candidateId,
      createdById: offers.createdById,
      title: offers.title,
    })
    .from(offers)
    .where(and(eq(offers.workspaceId, workspaceId), eq(offers.id, offerId)))
    .limit(1);
  return offer ?? null;
}
