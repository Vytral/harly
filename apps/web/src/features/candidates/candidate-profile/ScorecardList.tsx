import { useTranslations } from "next-intl";
import { Minus, ThumbsDown, ThumbsUp } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { RelativeTime } from "@/lib/date-hydration";
import { cn } from "@/lib/utils";
import { stageLabel } from "@/features/pipeline/stage-label";

import type { Scorecard } from "./types";

const RATING_META = {
  strong: {
    icon: ThumbsUp,
    className: "text-primary",
    accent: "bg-lime",
  },
  mixed: {
    icon: Minus,
    className: "text-clay",
    accent: "bg-clay",
  },
  weak: {
    icon: ThumbsDown,
    className: "text-destructive",
    accent: "bg-destructive",
  },
} as const;

export function ScorecardList({
  scorecards,
  hiddenCount = 0,
}: {
  scorecards: Scorecard[];
  hiddenCount?: number;
}) {
  const t = useTranslations("features.candidates.scorecardList");
  const tStages = useTranslations("labels.pipeline.stages");
  const tCriteria = useTranslations("features.scorecardCriteria");
  return (
    <div className="space-y-3 duration-300 animate-in fade-in slide-in-from-bottom-1">
      {hiddenCount > 0 ? (
        <p className="rounded-xl border border-dashed border-border/70 bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
          {t("blindNotice", { count: hiddenCount })}
        </p>
      ) : null}
      {scorecards.map((scorecard) => {
        const meta = RATING_META[scorecard.rating];
        return (
          <div
            key={scorecard.id}
            className="relative overflow-hidden rounded-2xl border border-border/70 bg-card shadow-sm"
          >
            <span
              aria-hidden
              className={cn("absolute inset-y-0 left-0 w-1", meta.accent)}
            />
            <div className="space-y-2 p-5 pl-6">
              <div className="flex items-center justify-between gap-3">
                <span
                  className={cn(
                    "flex items-center gap-1.5 text-sm font-semibold",
                    meta.className,
                  )}
                >
                  <meta.icon className="size-4" strokeWidth={2} />
                  {t(`rating.${scorecard.rating}`)}
                </span>
                {scorecard.stageName ? (
                  <Badge variant="neutral">{stageLabel(scorecard.stageName, tStages)}</Badge>
                ) : null}
              </div>
              {scorecard.criteria && scorecard.criteria.length > 0 ? (
                <div className="space-y-1.5">
                  {scorecard.criteriaVersion ? (
                    <p className="text-xs text-muted-foreground">
                      {tCriteria("heading", { version: scorecard.criteriaVersion })}
                    </p>
                  ) : null}
                  <ul className="space-y-1.5">
                    {scorecard.criteria.map((entry) => (
                      <li key={entry.key} className="rounded-[var(--radius-inner)] bg-card-inset px-3 py-2 text-sm">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                          <span className="min-w-0 font-medium break-words hyphens-auto">{entry.label}</span>
                          <span className="text-xs text-muted-foreground">
                            {tCriteria(`ratings.${entry.rating ?? 0}`)}
                          </span>
                        </div>
                        {entry.note ? (
                          <p className="mt-1 whitespace-pre-line break-words">{entry.note}</p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {scorecard.comment ? (
                <p className="whitespace-pre-line text-sm">{scorecard.comment}</p>
              ) : null}
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                {scorecard.authorName ? (
                  <UserAvatar
                    name={scorecard.authorName}
                    src={scorecard.authorImage}
                    size="sm"
                    className="size-5 text-[8px]"
                  />
                ) : null}
                <span>
                  {scorecard.isMine ? t("you") : (scorecard.authorName ?? t("someone"))} ·{" "}
                  <RelativeTime value={scorecard.createdAt} />
                  {scorecard.editedAt ? (
                    <>
                      {" · "}
                      {tCriteria("edited")} <RelativeTime value={scorecard.editedAt} />
                    </>
                  ) : null}
                </span>
              </p>
            </div>
          </div>
        );
      })}
    </div>
  );
}
