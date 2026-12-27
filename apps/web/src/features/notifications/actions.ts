"use server";

import { revalidatePath } from "next/cache";
import { and, eq, isNull, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { db, notifications } from "@harly/db";

import {
  listNotificationsPage,
  NOTIFICATION_FILTERS,
  type NotificationFilter,
} from "@/features/notifications/data";
import { getWorkspaceContext } from "@/features/workspaces/context";

const idSchema = z.object({ notificationId: z.uuid() });
const untilSchema = z.object({ until: z.uuid().optional() });
const pageSchema = z.object({ filter: z.enum(NOTIFICATION_FILTERS), cursor: z.string().max(80) });
const idsSchema = z.object({
  notificationIds: z.array(z.uuid()).min(1).max(100),
});

function revalidateNotifications() {
  revalidatePath("/dashboard/notifications");
  revalidatePath("/dashboard", "layout");
}

/** Mark one notification as read. */
export async function markNotificationRead(input: {
  notificationId: string;
}): Promise<{ success: boolean }> {
  const parsed = idSchema.safeParse(input);
  if (!parsed.success) return { success: false };

  const { organization: workspace, user } = await getWorkspaceContext();

  await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(notifications.id, parsed.data.notificationId),
        eq(notifications.workspaceId, workspace.id),
        eq(notifications.userId, user.id),
      ),
    );

  revalidateNotifications();
  return { success: true };
}

/** Mark one notification as unread. */
export async function markNotificationUnread(input: {
  notificationId: string;
}): Promise<{ success: boolean }> {
  const parsed = idSchema.safeParse(input);
  if (!parsed.success) return { success: false };

  const { organization: workspace, user } = await getWorkspaceContext();

  await db
    .update(notifications)
    .set({ readAt: null })
    .where(
      and(
        eq(notifications.id, parsed.data.notificationId),
        eq(notifications.workspaceId, workspace.id),
        eq(notifications.userId, user.id),
      ),
    );

  revalidateNotifications();
  return { success: true };
}

/** The next page of the signed-in member's own list. */
export async function loadNotificationsPage(input: {
  filter: NotificationFilter;
  cursor: string;
}) {
  const parsed = pageSchema.parse(input);
  return listNotificationsPage(parsed);
}

/**
 * Mark unread notifications as read. With `until`, the newest one the person
 * was looking at, whatever arrived after it stays unread.
 */
export async function markAllNotificationsRead(input?: {
  until?: string;
}): Promise<{ success: boolean }> {
  const parsed = untilSchema.safeParse(input ?? {});
  if (!parsed.success) return { success: false };

  const { organization: workspace, user } = await getWorkspaceContext();
  const own = and(
    eq(notifications.workspaceId, workspace.id),
    eq(notifications.userId, user.id),
  );

  const { until } = parsed.data;
  await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(
      and(
        own,
        isNull(notifications.readAt),
        // Gone, or someone else's: nothing is newer than nothing, so none match.
        until
          ? sql`(${notifications.createdAt}, ${notifications.id}) <= (select ${notifications.createdAt}, ${notifications.id} from ${notifications} where ${and(own, eq(notifications.id, until))})`
          : undefined,
      ),
    );

  revalidateNotifications();
  return { success: true };
}

/** Delete a single notification. */
export async function deleteNotification(input: {
  notificationId: string;
}): Promise<{ success: boolean }> {
  const parsed = idSchema.safeParse(input);
  if (!parsed.success) return { success: false };

  const { organization: workspace, user } = await getWorkspaceContext();

  await db
    .delete(notifications)
    .where(
      and(
        eq(notifications.id, parsed.data.notificationId),
        eq(notifications.workspaceId, workspace.id),
        eq(notifications.userId, user.id),
      ),
    );

  revalidateNotifications();
  return { success: true };
}

/** Delete multiple notifications. */
export async function deleteNotifications(input: {
  notificationIds: string[];
}): Promise<{ success: boolean }> {
  const parsed = idsSchema.safeParse(input);
  if (!parsed.success) return { success: false };

  const { organization: workspace, user } = await getWorkspaceContext();

  await db
    .delete(notifications)
    .where(
      and(
        inArray(notifications.id, parsed.data.notificationIds),
        eq(notifications.workspaceId, workspace.id),
        eq(notifications.userId, user.id),
      ),
    );

  revalidateNotifications();
  return { success: true };
}

/** Delete every notification belonging to the current user in this workspace. */
export async function deleteAllNotifications(): Promise<{ success: boolean }> {
  const { organization: workspace, user } = await getWorkspaceContext();

  await db
    .delete(notifications)
    .where(
      and(
        eq(notifications.workspaceId, workspace.id),
        eq(notifications.userId, user.id),
      ),
    );

  revalidateNotifications();
  return { success: true };
}
