import { getTranslations } from "next-intl/server";

import { Skeleton } from "@/components/ui/skeleton";
import { SlowLoading } from "@/components/dashboard/SlowLoading";

export default async function NotificationsLoading() {
  const t = await getTranslations("pages.notifications");
  return (
    <>
      <SlowLoading />
      <div className="space-y-3" aria-busy="true">
        <span className="sr-only">{t("loading")}</span>
        <Skeleton className="h-8 w-64 max-w-full rounded-full" />
        <div className="space-y-2 rounded-[var(--radius-card)] bg-card p-4 shadow-[var(--shadow-card)]">
          {[0, 1, 2, 3, 4].map((row) => (
            <Skeleton key={row} className="h-12 w-full rounded-[var(--radius-inner)]" />
          ))}
        </div>
      </div>
    </>
  );
}
