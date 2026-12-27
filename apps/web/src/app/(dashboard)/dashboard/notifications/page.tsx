import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { getTranslations } from "next-intl/server";

import { PageTitle } from "@/components/dashboard/PageTitleContext";
import { InboxList } from "@/features/notifications/InboxList";
import {
  getUnreadNotificationCount,
  listNotificationsPage,
  NOTIFICATION_FILTERS,
} from "@/features/notifications/data";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("pages.notifications.title");
}

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ filter?: string | string[] }>;
}) {
  const t = await getTranslations("pages.notifications");
  const requested = (await searchParams).filter;
  const filter = NOTIFICATION_FILTERS.find((value) => value === requested) ?? "all";
  // Both read the signed-in member's own notices and nobody else's.
  const [page, unread] = await Promise.all([
    listNotificationsPage({ filter }),
    getUnreadNotificationCount(),
  ]);

  return (
    <div className="space-y-5">
      <PageTitle title={t("title")} />
      <p className="text-sm text-soft-ink">
        <Link
          href={"/account#notifications" as Route}
          className="rounded font-medium text-near-ink underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
        >
          {t("settings")}
        </Link>
      </p>
      {/* A new first page starts the list over. */}
      <InboxList
        key={`${filter}:${page.items[0]?.id ?? ""}:${page.nextCursor ?? ""}`}
        filter={filter}
        page={page}
        unread={unread}
      />
    </div>
  );
}
