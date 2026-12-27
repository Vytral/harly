"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

import type { Outcome } from "./session-state";

const ORDER: readonly Outcome[] = ["advanced", "moved", "rejected", "skipped", "changed"];

export function ReviewSummary({
  summary,
  onReviewSkipped,
  onExit,
  onAskFeedback,
}: {
  summary: Record<Outcome, number>;
  onReviewSkipped: () => void;
  onExit: () => void;
  onAskFeedback?: () => void;
}) {
  const t = useTranslations("features.reviewSession.summary");
  const heading = useRef<HTMLHeadingElement>(null);
  const reviewed = summary.advanced + summary.moved + summary.rejected;

  useEffect(() => heading.current?.focus(), []);

  return (
    <Card className="mx-auto mt-10 w-full max-w-md gap-4 px-6 py-8 text-center">
      <h1 ref={heading} tabIndex={-1} className="font-display text-[24px] text-near-ink outline-none">
        {t("title", { count: reviewed })}
      </h1>
      <ul className="space-y-1 text-[14px] text-soft-ink">
        {ORDER.filter((outcome) => summary[outcome] > 0).map((outcome) => (
          <li key={outcome}>{t(outcome, { count: summary[outcome] })}</li>
        ))}
      </ul>
      <div className="flex flex-wrap justify-center gap-2">
        {summary.skipped > 0 ? (
          <Button variant="outline" onClick={onReviewSkipped}>
            {t("reviewSkipped")}
          </Button>
        ) : null}
        {onAskFeedback ? (
          <Button variant="outline" onClick={onAskFeedback}>
            {t("secondOpinion")}
          </Button>
        ) : null}
        <Button onClick={onExit}>{t("done")}</Button>
      </div>
    </Card>
  );
}
