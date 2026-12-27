"use client";

import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** A card or list that failed on its own. A whole route uses `RouteError`. */
export function ErrorState({
  title,
  description,
  onRetry,
  compact = false,
  className,
}: {
  title?: string;
  description?: ReactNode;
  onRetry?(): void;
  compact?: boolean;
  className?: string;
}) {
  const t = useTranslations("ui.errorState");
  return (
    <div
      role="alert"
      className={cn("flex flex-col items-center text-center", compact ? "gap-2 px-4 py-6" : "gap-3 px-6 py-12", className)}
    >
      <AlertTriangle aria-hidden className={cn("text-soft-ink", compact ? "size-4" : "size-6")} />
      <p className="text-[15px] font-semibold tracking-tight text-near-ink">{title ?? t("title")}</p>
      <div className="max-w-md text-sm leading-6 text-soft-ink">{description ?? t("description")}</div>
      {onRetry ? (
        <Button type="button" variant="outline" size="sm" onClick={onRetry} className="mt-1">
          {t("retry")}
        </Button>
      ) : null}
    </div>
  );
}
