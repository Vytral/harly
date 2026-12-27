"use client";

import { useTranslations } from "next-intl";

import { RouteError } from "@/components/ui/route-error";

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations("pages.dashboardRoot.error");
  return <RouteError error={error} reset={reset} title={t("title")} message={t("description")} />;
}
