"use client";

import { useConfirm } from "@/components/ui/confirm-dialog";
import { useState, useTransition } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  CheckCheck,
  EllipsisVertical,
  Eye,
  EyeOff,
  Trash2,
} from "lucide-react";

import {
  markAllNotificationsRead,
  markNotificationRead,
  markNotificationUnread,
  deleteNotification,
  deleteAllNotifications,
  loadNotificationsPage,
} from "@/features/notifications/actions";
import type {
  NotificationFilter,
  NotificationItem,
  NotificationPage,
} from "@/features/notifications/data";
import { NotificationTypeIcon } from "@/features/notifications/notification-icons";
import { ActorAvatar } from "@/features/notifications/actor-avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useRealtimeEvent } from "@/components/dashboard/RealtimeProvider";
import { RelativeTime } from "@/lib/date-hydration";
import { cn } from "@/lib/utils";

const FILTERS = ["all", "unread", "mentions"] as const;

/**
 * The full list, newest first, read a page at a time. The server renders the
 * first page; older ones are appended. Remounted when the first page changes.
 */
export function InboxList({
  filter,
  page,
  unread,
}: {
  filter: NotificationFilter;
  page: NotificationPage;
  unread: number;
}) {
  const router = useRouter();
  const t = useTranslations("features.notifications.inboxList");
  const confirm = useConfirm();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [older, setOlder] = useState<NotificationPage[]>([]);
  const [arrived, setArrived] = useState(false);
  const pages = [page, ...older];
  const items = pages.flatMap((part) => part.items);
  const nextCursor = pages.at(-1)!.nextCursor;

  // Not reloaded under the reader: they ask for what arrived.
  useRealtimeEvent("notifications.invalidate", () => setArrived(true));

  /** Change something, then read again what is on screen. */
  async function reread() {
    const next: NotificationPage[] = [];
    let cursor = page.nextCursor;
    for (let i = 0; i < older.length && cursor; i += 1) {
      const part = await loadNotificationsPage({ filter, cursor });
      next.push(part);
      cursor = part.nextCursor;
    }
    setOlder(next);
    router.refresh();
  }

  function loadMore() {
    if (!nextCursor) return;
    setError(null);
    startTransition(async () => {
      try {
        const part = await loadNotificationsPage({ filter, cursor: nextCursor });
        setOlder((current) => [...current, part]);
      } catch {
        setError(t("loadFailed"));
      }
    });
  }

  function open(item: NotificationItem) {
    setError(null);
    startTransition(async () => {
      if (!item.read) {
        try {
          const result = await markNotificationRead({
            notificationId: item.id,
          });
          if (!result.success)
            setError(t("markReadFailed"));
        } catch {
          setError(t("markReadFailed"));
        }
      }
      if (item.href) {
        router.push(item.href as Route);
      } else {
        await reread();
      }
    });
  }

  function toggleRead(item: NotificationItem) {
    setError(null);
    startTransition(async () => {
      try {
        const result = item.read
          ? await markNotificationUnread({ notificationId: item.id })
          : await markNotificationRead({ notificationId: item.id });
        if (!result.success) {
          setError(t("updateFailed"));
          return;
        }
      } catch {
        setError(t("updateFailed"));
        return;
      }
      await reread();
    });
  }

  function remove(item: NotificationItem) {
    setError(null);
    startTransition(async () => {
      try {
        const result = await deleteNotification({ notificationId: item.id });
        if (!result.success) {
          setError(t("deleteFailed"));
          return;
        }
      } catch {
        setError(t("deleteFailed"));
        return;
      }
      await reread();
    });
  }

  function markAll() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await markAllNotificationsRead(
          items[0] ? { until: items[0].id } : undefined,
        );
        if (!result.success) {
          setError(t("markAllFailed"));
          return;
        }
      } catch {
        setError(t("markAllFailed"));
        return;
      }
      await reread();
    });
  }

  async function removeAll() {
    if (
      !(await confirm({
        tone: "destructive",
        title: t("deleteAllTitle"),
        description: t("deleteAllDescription"),
        confirmLabel: t("deleteAll"),
      }))
    )
      return;
    setError(null);
    startTransition(async () => {
      try {
        const result = await deleteAllNotifications();
        if (!result.success) {
          setError(t("deleteAllFailed"));
          return;
        }
      } catch {
        setError(t("deleteAllFailed"));
        return;
      }
      await reread();
    });
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3">
        <nav aria-label={t("filterLabel")} className="flex flex-wrap items-center gap-1.5">
          {FILTERS.map((value) => (
            <Link
              key={value}
              href={
                (value === "all"
                  ? "/dashboard/notifications"
                  : `/dashboard/notifications?filter=${value}`) as Route
              }
              aria-current={filter === value ? "page" : undefined}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
                filter === value
                  ? "bg-near-ink text-pure-snow"
                  : "bg-soft-kraft text-soft-ink hover:bg-row-wash hover:text-near-ink",
              )}
            >
              {t(value)}
              {value === "unread" && unread > 0 ? (
                <span className="tabular-nums opacity-70">{unread}</span>
              ) : null}
            </Link>
          ))}
        </nav>

        <div className="flex items-center gap-2">
          {unread > 0 ? (
            <Button
              size="sm"
              variant="outline"
              onClick={markAll}
              disabled={isPending}
            >
              <CheckCheck className="size-4" />
              {t("markAllRead")}
            </Button>
          ) : null}
          {items.length > 0 ? (
            <Button size="sm" variant="ghost" onClick={removeAll} disabled={isPending}>
              <Trash2 className="size-4" />
              {t("deleteAll")}
            </Button>
          ) : null}
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {arrived ? (
        <div role="status" className="flex flex-wrap items-center gap-2 text-sm text-soft-ink">
          <span>{t("arrived")}</span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setArrived(false);
              setOlder([]);
              router.refresh();
            }}
          >
            {t("showArrived")}
          </Button>
        </div>
      ) : null}

      {items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-[var(--radius-card)] bg-card px-6 py-12 text-center shadow-[var(--shadow-card)]">
          <p className="text-sm font-medium">{t(`empty.${filter}.title`)}</p>
          <p className="max-w-sm text-sm text-soft-ink">{t(`empty.${filter}.help`)}</p>
        </div>
      ) : (
        <ul className="overflow-hidden rounded-[var(--radius-card)] bg-card p-2 shadow-[var(--shadow-card)]">
          {items.map((item) => (
            <li
              key={item.id}
              className={cn(
                "group flex w-full items-start gap-3 rounded-[var(--radius-inner)] px-3 py-3 transition-colors hover:bg-row-wash/60",
                !item.read && "bg-lime-wash/50",
              )}
            >
              <button
                type="button"
                onClick={() => open(item)}
                disabled={isPending}
                className="flex min-w-0 flex-1 items-start gap-3 text-left"
              >
                <span className="relative shrink-0">
                  <NotificationTypeIcon type={item.type} />
                  {item.actorAvatar ? (
                    <span className="absolute -bottom-1 -right-1">
                      <ActorAvatar
                        name={item.actorName}
                        avatar={item.actorAvatar}
                        size="sm"
                      />
                    </span>
                  ) : null}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span
                      className={cn(
                        "truncate text-sm",
                        item.read ? "text-soft-ink" : "font-medium text-near-ink",
                      )}
                    >
                      {item.title}
                    </span>
                    {!item.read ? (
                      <span
                        role="img"
                        aria-label={t("unread")}
                        className="size-2 shrink-0 rounded-full bg-chartreuse-signal ring-1 ring-success-olive/30"
                      />
                    ) : null}
                  </span>
                  {item.body ? (
                    <span className="mt-0.5 line-clamp-2 block text-sm text-soft-ink">
                      {item.body}
                    </span>
                  ) : null}
                  <span className="mt-1 block text-xs text-soft-ink">
                    {item.actorName ? (
                      <span className="font-medium text-near-ink/70">
                        {item.actorName}
                      </span>
                    ) : null}
                    {item.actorName ? " · " : null}
                    <RelativeTime value={item.createdAt} />
                  </span>
                </span>
              </button>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="size-8 shrink-0 max-md:opacity-100 opacity-0 transition-opacity group-hover:opacity-100 data-[state=open]:opacity-100"
                  >
                    <EllipsisVertical className="size-4" />
                    <span className="sr-only">{t("actionsFor", { title: item.title })}</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onClick={() => toggleRead(item)}
                    disabled={isPending}
                  >
                    {item.read ? (
                      <>
                        <EyeOff className="size-4" />
                        {t("markUnread")}
                      </>
                    ) : (
                      <>
                        <Eye className="size-4" />
                        {t("markRead")}
                      </>
                    )}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => remove(item)}
                    disabled={isPending}
                    className="text-destructive focus:text-destructive"
                  >
                    <Trash2 className="size-4" />
                    {t("delete")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          ))}
        </ul>
      )}

      {nextCursor ? (
        <div className="flex justify-center">
          <Button variant="outline" size="sm" onClick={loadMore} disabled={isPending}>
            {t("loadMore")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
