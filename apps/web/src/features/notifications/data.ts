import "server-only";

import { and, desc, eq, isNull, sql, type SQL } from "drizzle-orm";

import { db, notifications, user as authUsers } from "@harly/db";

import { getWorkspaceContext } from "@/features/workspaces/context";
import { getTranslations } from "@/i18n/server";

import { hiddenNotices } from "./access";
import { localizeNotification } from "./copy";

export type NotificationItem = {
  id: string;
  type: string;
  title: string;
  body: string | null;
  href: string | null;
  actorName: string | null;
  actorAvatar: string | null;
  read: boolean;
  createdAt: string;
};

export const NOTIFICATION_FILTERS = ["all", "unread", "mentions"] as const;
export type NotificationFilter = (typeof NOTIFICATION_FILTERS)[number];

export type NotificationPage = {
  items: NotificationItem[];
  /** Pass back to read older ones; null at the end. */
  nextCursor: string | null;
};

const PAGE_SIZE = 30;
/** Database precision: a JavaScript date would lose the microseconds. */
const CURSOR = /^(\d{4}-\d{2}-\d{2} [0-9:.+-]+)\|([0-9a-f-]{36})$/;

/** Read the signed-in member's notices and judge what they may still name. */
async function readNotifications(where: SQL | undefined, limit: number) {
  const { organization: workspace, user, roleKey } = await getWorkspaceContext();

  const rows = await db
    .select({
      id: notifications.id,
      type: notifications.type,
      title: notifications.title,
      body: notifications.body,
      metadata: notifications.metadata,
      href: notifications.href,
      dedupeKey: notifications.dedupeKey,
      readAt: notifications.readAt,
      createdAt: notifications.createdAt,
      stamp: sql<string>`${notifications.createdAt}::text`,
      actorName: authUsers.name,
      actorAvatar: authUsers.image,
    })
    .from(notifications)
    .leftJoin(authUsers, eq(authUsers.id, notifications.actorId))
    .where(
      and(
        eq(notifications.workspaceId, workspace.id),
        eq(notifications.userId, user.id),
        where,
      ),
    )
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit);

  const hidden = await hiddenNotices(
    { workspaceId: workspace.id, userId: user.id, role: roleKey },
    rows,
  );
  const t = await getTranslations("labels.notifications");
  return rows.map((row) => ({
    stamp: row.stamp,
    item: {
      id: row.id,
      type: row.type,
      ...(hidden.has(row.id)
        ? {
            title: t("unavailable.title"),
            body: null,
            href: null,
            actorName: null,
            actorAvatar: null,
          }
        : {
            ...localizeNotification(row, t),
            href: row.href,
            actorName: row.actorName,
            actorAvatar: row.actorAvatar,
          }),
      read: row.readAt !== null,
      createdAt: row.createdAt.toISOString(),
    } satisfies NotificationItem,
  }));
}

/** Current user's notifications in the active workspace, newest first. */
export async function listNotifications(limit = 50): Promise<NotificationItem[]> {
  return (await readNotifications(undefined, limit)).map((row) => row.item);
}

/** One page of the same list, older than `cursor`. */
export async function listNotificationsPage(input: {
  filter?: NotificationFilter;
  cursor?: string | null;
}): Promise<NotificationPage> {
  const after = input.cursor ? CURSOR.exec(input.cursor) : null;
  if (input.cursor && !after) return { items: [], nextCursor: null };
  const rows = await readNotifications(
    and(
      input.filter === "unread" ? isNull(notifications.readAt) : undefined,
      input.filter === "mentions" ? eq(notifications.type, "note.mentioned") : undefined,
      after
        ? sql`(${notifications.createdAt}, ${notifications.id}) < (${after[1]}::timestamptz, ${after[2]}::uuid)`
        : undefined,
    ),
    PAGE_SIZE + 1,
  );
  const page = rows.slice(0, PAGE_SIZE);
  const last = page.at(-1);
  return {
    items: page.map((row) => row.item),
    nextCursor: rows.length > PAGE_SIZE && last ? `${last.stamp}|${last.item.id}` : null,
  };
}

export async function getUnreadNotificationCount(): Promise<number> {
  const { organization: workspace, user } = await getWorkspaceContext();

  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(notifications)
    .where(
      and(
        eq(notifications.workspaceId, workspace.id),
        eq(notifications.userId, user.id),
        isNull(notifications.readAt),
      ),
    );
  return row?.count ?? 0;
}
