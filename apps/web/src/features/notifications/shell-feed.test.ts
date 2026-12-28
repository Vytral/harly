import { expect, it, vi } from "vitest";

const data = vi.hoisted(() => ({
  listNotifications: vi.fn(),
  getUnreadNotificationCount: vi.fn(),
}));
vi.mock("./data", () => data);

import { readShellFeed } from "./shell-feed";

it("holds one database connection at a time", async () => {
  let answer!: (items: unknown[]) => void;
  data.listNotifications.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  data.getUnreadNotificationCount.mockResolvedValue(3);

  const feed = readShellFeed(8);
  await Promise.resolve();
  expect(data.getUnreadNotificationCount).not.toHaveBeenCalled();

  answer([]);
  await expect(feed).resolves.toEqual({ items: [], unread: 3 });
});
