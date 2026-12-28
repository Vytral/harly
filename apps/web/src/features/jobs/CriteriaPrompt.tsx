"use client";

import type { Route } from "next";
import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { ListChecks, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

const storageKey = (jobId: string) => `harly:criteria-prompt:${jobId}`;
const subscribe = () => () => {};

/** "Decide what you will score", once a job is published without criteria. */
export function CriteriaPrompt({ jobId }: { jobId: string }) {
  const t = useTranslations("features.jobs.criteriaPrompt");
  const [dismissed, setDismissed] = useState(false);
  // Hidden on the server, so a dismissed prompt never flashes.
  const remembered = useSyncExternalStore(
    subscribe,
    () => window.localStorage.getItem(storageKey(jobId)) === "1",
    () => true,
  );
  if (dismissed || remembered) return null;

  return (
    <Card className="flex-row flex-wrap items-center gap-3 p-4">
      <ListChecks className="size-5 shrink-0 text-soft-ink" aria-hidden />
      <div className="min-w-0 flex-1 basis-52">
        <h2 className="text-[14.5px] font-semibold text-near-ink">{t("title")}</h2>
        <p className="text-[13px] text-soft-ink">{t("body")}</p>
      </div>
      <div className="flex items-center gap-1">
        <Button asChild size="sm" className="h-11 sm:h-8">
          <Link href={`/dashboard/jobs/${jobId}/criteria` as Route}>{t("action")}</Link>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-11 sm:size-8"
          aria-label={t("dismiss")}
          onClick={() => {
            window.localStorage.setItem(storageKey(jobId), "1");
            setDismissed(true);
          }}
        >
          <X className="size-4" />
        </Button>
      </div>
    </Card>
  );
}
