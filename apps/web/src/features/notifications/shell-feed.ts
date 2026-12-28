import { getUnreadNotificationCount, listNotifications } from "./data";

/**
 * The bell's first page and its count, one after the other: a Worker request has
 * two connections, and a notifications table that does not answer must not take
 * both, or the frame and the page wait behind the bell.
 */
export async function readShellFeed(limit: number) {
  const items = await listNotifications(limit);
  return { items, unread: await getUnreadNotificationCount() };
}
