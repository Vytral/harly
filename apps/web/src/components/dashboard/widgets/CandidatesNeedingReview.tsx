import Link from "next/link";
import { useTranslations } from "next-intl";
import type { Route } from "next";
import { ClipboardCheck, MessageSquareText } from "lucide-react";

import { Button } from "@/components/ui/button";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { TONE_TEXT_CLASS } from "@/lib/status-tone";
import { cn } from "@/lib/utils";
import type { ReviewCandidates } from "@/features/dashboard/widgets";
import { REVIEW_QUEUE_HREF, reviewApplicationHref, type ReviewQueueSection } from "@/features/review/rules";
import { stageLabel } from "@/features/pipeline/stage-label";
import { CardHeader } from "@/components/ui/card";
import { Tile, TileLink, TileMoreLink } from "./primitives";

/** Waiting longer than this reads as needing our action (warning tone). */
const LATE_AFTER_DAYS = 3;

/**
 * One half of my review queue, longest-waiting first: resumes to screen
 * (`section="review"`) or feedback I owe (`section="feedback"`). The header
 * count is the section's real total; each row opens that application in queue
 * mode. Home hides or folds the card when the section is empty.
 */
export function CandidatesNeedingReview({
  review,
  section,
  className,
}: {
  review: ReviewCandidates;
  section: ReviewQueueSection;
  className?: string;
}) {
  const t = useTranslations("shell.candidateReview");
  const tStages = useTranslations("labels.pipeline.stages");
  return (
    <Tile className={className}>
      <CardHeader
        className="pt-5"
        icon={section === "feedback" ? MessageSquareText : ClipboardCheck}
        title={section === "feedback" ? t("feedbackTitle") : t("resumesTitle")}
        count={review.total}
        action={<TileLink href={REVIEW_QUEUE_HREF as Route}>{t("viewAll")}</TileLink>}
      />
      <div className="flex flex-1 flex-col px-2 pb-3 pt-3">
        <ul className="flex flex-1 flex-col gap-0.5">
          {review.items.map((c) => {
            const href = reviewApplicationHref(c.candidateId, c.applicationId) as Route;
            const stage = c.stage ? stageLabel(c.stage, tStages) : null;
            return (
              <li
                key={c.applicationId}
                className="flex items-center gap-3 rounded-[var(--radius-md)] pr-3 transition-colors hover:bg-row-wash"
              >
                <Link
                  href={href}
                  className="flex min-w-0 flex-1 items-center gap-3 rounded-[var(--radius-md)] py-2.5 pl-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                >
                  <UserAvatar name={c.name} src={c.avatarUrl} fallbackSrcs={c.avatarFallbackSrcs} size="sm" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-body font-medium text-near-ink" title={c.name}>
                      {c.name}
                    </p>
                    <p className="truncate text-caption text-soft-ink">
                      {stage ? `${c.job} · ${stage}` : c.job}
                    </p>
                  </div>
                  <p className="shrink-0 text-right text-caption">
                    {section === "feedback" ? (
                      <span className="text-near-ink">{t(c.action)} · </span>
                    ) : null}
                    <span
                      className={cn(
                        "tabular-nums",
                        c.ageDays > LATE_AFTER_DAYS ? TONE_TEXT_CLASS.warning : "text-soft-ink",
                      )}
                    >
                      {c.ageDays <= 0 ? t("newToday") : t("waitingDays", { count: c.ageDays })}
                    </span>
                  </p>
                </Link>
                <Button variant="outline" size="sm" className="shrink-0 max-sm:hidden" asChild>
                  <Link href={href}>{section === "feedback" ? t("giveFeedback") : t("review")}</Link>
                </Button>
              </li>
            );
          })}
        </ul>
        {review.total > review.items.length ? (
          <TileMoreLink href={REVIEW_QUEUE_HREF as Route}>
            {t("more", { count: review.total - review.items.length })}
          </TileMoreLink>
        ) : null}
      </div>
    </Tile>
  );
}
