import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { z } from "zod";

import { PageHeader } from "@/components/ui/PageHeader";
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
      <PageHeader
        back={{ href: "/settings/ai", label: t("back") }}
        title={t("title")}
        description={t("intro", { timeZone: report.timeZone })}
      />
      <AiLimitsCard limit={report.limit} concurrency={report.concurrency} warningPercent={WARNING_PERCENT} />
      <UsageReport report={report} t={t} locale={locale} />
    </div>
  );
}
