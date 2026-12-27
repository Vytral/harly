import { getTranslations } from "next-intl/server";

import { Skeleton } from "@/components/ui/skeleton";
import { SlowLoading } from "@/components/dashboard/SlowLoading";

export default async function AiUsageLoading() {
  const t = await getTranslations("pages.settingsAi.loading");
  return (
    <>
      <SlowLoading />
      <div aria-busy="true" className="space-y-5">
        <span className="sr-only">{t("label")}</span>
        <Skeleton className="h-14 w-full max-w-xl" />
        <Skeleton className="h-64 w-full rounded-[var(--radius-card)]" />
        <Skeleton className="h-64 w-full rounded-[var(--radius-card)]" />
      </div>
    </>
  );
}
