"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export type LoadingShape = "rows" | "cards" | "form" | "timeline";

const DEFAULT_COUNT: Record<LoadingShape, number> = { rows: 5, cards: 3, form: 4, timeline: 4 };

/**
 * Skeleton for a client fetch (routes keep `loading.tsx`). Says so when the wait
 * passes `slowAfterMs` and offers `onRetry`; remount (change `key`) to restart
 * that clock.
 */
export function LoadingState({
  label,
  shape,
  count,
  slowAfterMs = 8000,
  onRetry,
  className,
}: {
  label: string;
  shape: LoadingShape;
  count?: number;
  slowAfterMs?: number;
  onRetry?(): void;
  className?: string;
}) {
  const t = useTranslations("ui.loadingState");
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), slowAfterMs);
    return () => clearTimeout(timer);
  }, [slowAfterMs]);

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div role="status" className="text-sm text-soft-ink">
        <span className="sr-only">{label}</span>
        {slow ? <span className="block">{t("slow")}</span> : null}
      </div>
      {slow && onRetry ? (
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={onRetry}>
          {t("retry")}
        </Button>
      ) : null}
      <div aria-hidden className={cn("flex flex-col gap-3", shape === "cards" && "sm:grid sm:grid-cols-3")}>
        {Array.from({ length: count ?? DEFAULT_COUNT[shape] }, (_, index) => (
          <Shape key={index} shape={shape} />
        ))}
      </div>
    </div>
  );
}

function Shape({ shape }: { shape: LoadingShape }) {
  if (shape === "cards") return <Skeleton className="h-28 w-full" />;
  if (shape === "rows") return <Skeleton className="h-14 w-full" />;
  if (shape === "form") {
    return (
      <div className="space-y-2">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  }
  return (
    <div className="flex gap-3">
      <Skeleton className="size-8 shrink-0 rounded-full" />
      <div className="flex-1 space-y-2">
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-3 w-1/3" />
      </div>
    </div>
  );
}
