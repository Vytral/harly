"use client";

import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";

export function LoadMore({
  loading,
  label,
  onClick,
}: {
  loading: boolean;
  /** The section or column, so the button says what it extends. */
  label: string;
  onClick: () => void;
}) {
  const t = useTranslations("features.tasks.tasksView");
  return (
    <div className="flex justify-center p-2">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={loading}
        onClick={onClick}
        aria-label={t("loadMoreIn", { group: label })}
      >
        {loading ? t("loading") : t("loadMore")}
      </Button>
    </div>
  );
}
