import "server-only";

import { and, desc, eq, isNull } from "drizzle-orm";

import { candidatePortalNotifications, candidates, db } from "@harly/db";

import { getLocale, getTranslations } from "@/i18n/server";

import { localizePortalNotification } from "./notification-copy";
import { portalNotificationIsVisible } from "./rejection-visibility";

export type CandidatePortalNotificationItem = {
  id: string;
  type: string;
  title: string;
  body: string | null;
  href: string | null;
  read: boolean;
  createdAt: string;
};

/**
 * An interview notice opens the preparation page. Decided on reading, so what is
 * stored keeps working for notices already written and after a rollback.
 */
export function notificationHref(row: { type: string; href: string | null; metadata: unknown }): string | null {
  if (row.type !== "interview_scheduled" && row.type !== "interview_rescheduled") return row.href;
  const id = (row.metadata as { interviewId?: unknown } | null)?.interviewId;
  return typeof id === "string" && row.href?.startsWith("/portal/applications/") ? `/portal/interviews/${id}` : row.href;
}

export async function listCandidatePortalNotifications(input: {
  workspaceId: string;
  candidateId: string;
  limit?: number;
}): Promise<CandidatePortalNotificationItem[]> {
  const rows = await db
    .select({
      id: candidatePortalNotifications.id,
      type: candidatePortalNotifications.type,
      title: candidatePortalNotifications.title,
      body: candidatePortalNotifications.body,
      href: candidatePortalNotifications.href,
      params: candidatePortalNotifications.params,
      metadata: candidatePortalNotifications.metadata,
      readAt: candidatePortalNotifications.readAt,
      createdAt: candidatePortalNotifications.createdAt,
    })
    .from(candidatePortalNotifications)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, candidatePortalNotifications.candidateId),
        eq(candidates.workspaceId, candidatePortalNotifications.workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .where(
      and(
        eq(candidatePortalNotifications.workspaceId, input.workspaceId),
        eq(candidatePortalNotifications.candidateId, input.candidateId),
        portalNotificationIsVisible(),
      ),
    )
    .orderBy(desc(candidatePortalNotifications.createdAt))
    .limit(input.limit ?? 100);

  // Translated for the candidate reading them; rows written before localization keep their stored text.
  const t = await getTranslations("labels.portalNotifications");
  const locale = await getLocale();
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    ...localizePortalNotification(row, t, locale),
    href: notificationHref(row),
    read: row.readAt !== null,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function getCandidatePortalUnreadNotificationCount(input: {
  workspaceId: string;
  candidateId: string;
}): Promise<number> {
  const rows = await db
    .select({ id: candidatePortalNotifications.id })
    .from(candidatePortalNotifications)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, candidatePortalNotifications.candidateId),
        eq(candidates.workspaceId, candidatePortalNotifications.workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .where(
      and(
        eq(candidatePortalNotifications.workspaceId, input.workspaceId),
        eq(candidatePortalNotifications.candidateId, input.candidateId),
        portalNotificationIsVisible(),
        isNull(candidatePortalNotifications.readAt),
      ),
    )
    .limit(100);

  return rows.length;
}
