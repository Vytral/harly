import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { z } from "zod";

import { AiLimitsCard } from "@/features/ai-usage/AiLimitsCard";
import { getAiUsageReport } from "@/features/ai-usage/data";
import { UsageReport } from "@/features/ai-usage/UsageReport";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { WARNING_PERCENT } from "@/lib/ai/budget";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("features.aiUsage.title");
}

const search = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional().catch(undefined) });

export default async function AiUsagePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePagePermission("settings:edit");
  const { month } = search.parse(await searchParams);
  const [report, t, locale] = await Promise.all([
    getAiUsageReport({ month }),
    getTranslations("features.aiUsage"),
    getLocale(),
  ]);
  return (
    <div className="space-y-5">
      <div className="min-w-0">
        <Link href={"/settings/ai" as Route} className="text-[13px] font-medium text-soft-ink underline underline-offset-2">
          {t("back")}
        </Link>
        <h2 className="mt-1 break-words text-[17px] font-semibold text-near-ink">{t("title")}</h2>
        <p className="mt-1 max-w-prose text-sm text-muted-foreground">{t("intro", { timeZone: report.timeZone })}</p>
      </div>
      <AiLimitsCard limit={report.limit} concurrency={report.concurrency} warningPercent={WARNING_PERCENT} />
      <UsageReport report={report} t={t} locale={locale} />
    </div>
  );
}
