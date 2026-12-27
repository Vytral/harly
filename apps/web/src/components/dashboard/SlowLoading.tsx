"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";

/**
 * Says so when a route's skeleton has been up for too long. Retry reloads the
 * address: a navigation that hangs has nothing lighter to ask again.
 */
export function SlowLoading({ afterMs = 8000 }: { afterMs?: number }) {
  const t = useTranslations("ui.loadingState");
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), afterMs);
    return () => clearTimeout(timer);
  }, [afterMs]);

  if (!slow) return null;
  return (
    <div role="status" className="mb-4 flex flex-wrap items-center gap-3 text-sm text-soft-ink">
      {t("slow")}
      <Button type="button" variant="outline" size="sm" onClick={() => window.location.reload()}>
        {t("retry")}
      </Button>
    </div>
  );
}
