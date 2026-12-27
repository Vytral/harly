"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown as CaretDown, FileText, Users } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "@/lib/notification-island/toast";

import { bulkGenerateAiEvaluationsForJobAction } from "@/features/candidates/ai-actions";
import type { PipelineStage } from "@/features/pipeline/data";
import { loadRankingAction } from "@/features/pipeline/load-actions";
import { PIPELINE_PAGE_SIZE } from "@/features/pipeline/paging";
import type { RankedApplication } from "@/features/pipeline/ranking";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { cn } from "@/lib/utils";
import { CompactScore, HiddenScore } from "@/features/evaluations/ui/ScoreSummary";

const RECOMMENDATION_META = {
  strong_yes: { labelKey: "recommendationStrongYes", className: "bg-sage-wash text-success-olive" },
  yes: { labelKey: "recommendationYes", className: "bg-sage-wash text-success-olive" },
  maybe: { labelKey: "recommendationMaybe", className: "bg-warning/10 text-warning" },
  no: { labelKey: "recommendationNo", className: "bg-destructive/10 text-destructive" },
  needs_information: { labelKey: "recommendationNeedsInformation", className: "bg-muted text-muted-foreground" },
} as const;

/** The score on screen, which the order follows: a review replaces the automatic one. */
function visibleScore({ needsEvaluation, scoreFacts }: RankedApplication): number | null {
  if (needsEvaluation || !scoreFacts) return null;
  return scoreFacts.reviewedAt ? scoreFacts.reviewedScore : scoreFacts.score;
}

type JobCandidateRankingProps = {
  jobId: string;
  jobTitle: string;
  /** Active applications of the job, and how many are not rated yet. */
  counts: { active: number; unrated: number };
  stages: PipelineStage[];
  aiConfigured: boolean;
};

export function JobCandidateRanking({
  jobId,
  jobTitle,
  counts,
  stages,
  aiConfigured,
}: JobCandidateRankingProps) {
  const router = useRouter();
  const t = useTranslations("features.pipeline.JobCandidateRanking");
  const tPaging = useTranslations("features.pipeline.paging");
  const [ranking, setRanking] = useState(false);
  const [showOrder, setShowOrder] = useState(false);
  const stageNameById = useMemo(
    () => new Map(stages.map((stage) => [stage.id, stage.name])),
    [stages],
  );
  const [rows, setRows] = useState<RankedApplication[]>([]);
  const [loadingRows, startLoading] = useTransition();
  const scored = counts.active - counts.unrated;
  const unscored = counts.unrated;
  const scoredRankById = new Map(
    rows
      .filter((application) => visibleScore(application) != null)
      .map((application, index) => [application.id, index + 1]),
  );

  /** Reads `pages` pages from the top, keeping the old rows meanwhile. */
  function loadRows(pages: number) {
    startLoading(async () => {
      try {
        const read = await Promise.all(
          Array.from({ length: pages }, (_, page) =>
            loadRankingAction({ jobId, offset: page * PIPELINE_PAGE_SIZE }),
          ),
        );
        setRows(read.flat());
      } catch {
        toast.error(t("rankFailedRetry"));
      }
    });
  }

  // Read when opened, and again when the server data changed under it.
  const loadedPages = () => Math.max(1, Math.ceil(rows.length / PIPELINE_PAGE_SIZE));
  const reload = useEffectEvent(() => loadRows(loadedPages()));
  useEffect(() => {
    if (showOrder) reload();
  }, [showOrder, counts]);

  async function rankUnscored() {
    if (unscored === 0) return;

    setRanking(true);
    let totalSucceeded = 0;
    let totalFailed = 0;
    let totalFellBack = 0;
    try {
      for (let guard = 0; guard < 100; guard++) {
        const result = await bulkGenerateAiEvaluationsForJobAction({ jobId });
        if (!result.success) {
          toast.error(
            result.reason === "not_configured"
              ? t("evaluationUnavailable")
              : result.error ?? t("rankFailed"),
          );
          return;
        }

        totalSucceeded += result.succeeded;
        totalFailed += result.failed;
        totalFellBack += result.fellBack;
        // Rules-scored rows still count as "unscored" for AI, so another round
        // would re-score the same people. Stop and say so instead.
        if (result.remaining === 0 || result.succeeded === 0 || result.fellBack > 0) break;
      }

      if (totalFellBack > 0) {
        toast.warning(
          t("fellBackWarning", { fellBack: totalFellBack, total: totalSucceeded }),
        );
      } else if (totalSucceeded > 0 || totalFailed > 0) {
        toast.success(
          totalFailed > 0
            ? t("scoredWithFailures", { count: totalSucceeded, failed: totalFailed })
            : t("scoredOnly", { count: totalSucceeded }),
        );
      } else {
        toast.info(t("everyoneScored"));
      }
      router.refresh();
    } catch {
      toast.error(t("rankFailedRetry"));
    } finally {
      setRanking(false);
    }
  }

  /*
   * With nobody to rank, this panel used to occupy a full card explaining its
   * own emptiness , the board's first and largest element was AI apologising.
   * The pipeline already says the funnel is empty; AI staying silent is the
   * whole point of "optional guidance inside flows".
   */
  if (counts.active === 0) return null;

  return (
    <Card className="bg-lime-wash/70 py-4 dark:bg-card">
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            {/* Framed as a suggestion from a colleague, not a verdict. */}
            <p className="text-[14px] font-medium text-near-ink">
              {t("heading")}
            </p>
            <p className="truncate text-[12px] text-soft-ink">
              {unscored === 0
                ? t("allRated", { count: scored })
                : t("notRatedYet", { unscored, total: counts.active, jobTitle })}
            </p>
          </div>
          {unscored === 0 ? null : (
              <Button
                size="sm"
                variant="outline"
                onClick={rankUnscored}
                disabled={ranking}
              >
                <Users
                  className={cn(
                    "size-4",
                    ranking && "animate-pulse motion-reduce:animate-none",
                  )}
                />
                {ranking ? t("evaluating") : aiConfigured ? t("rateTheRest") : t("evaluateTheRest")}
              </Button>
            )}
        </div>

        {/*
          Collapsed by default. The board is what this page is for, and a
          five-row machine-ranked list sitting permanently above it means the
          first thing a recruiter reads every morning is a score, not a person.
          Open it when you want a second opinion.
        */}
        <button
          type="button"
          onClick={() => setShowOrder((value) => !value)}
          aria-expanded={showOrder}
          className="flex items-center gap-1.5 rounded-md text-[13px] font-medium text-soft-ink transition-colors hover:text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
        >
          <CaretDown
            className={cn(
              "size-3.5 transition-transform duration-200",
              !showOrder && "-rotate-90",
            )}
          />
          {showOrder ? t("hideSuggestedOrder") : t("showSuggestedOrder")}
        </button>

        {showOrder ? (
          <div className="divide-y divide-hairline overflow-hidden rounded-[var(--radius-inner)] bg-pure-snow">
            {rows.map((application) => {
              const recommendation = application.aiRecommendation;
              const meta = recommendation
                ? RECOMMENDATION_META[recommendation]
                : null;
              const hasEvaluation = !application.needsEvaluation;

              return (
                <div
                  key={application.id}
                  className="flex items-center gap-3 px-3 py-3 transition-colors hover:bg-row-wash/60 sm:px-4"
                >
                  <span className="w-5 shrink-0 text-center text-xs font-semibold tabular-nums text-soft-ink">
                    {scoredRankById.get(application.id) ?? "–"}
                  </span>
                  <Link
                    href={`/dashboard/candidates/${application.candidateId}`}
                    className="flex min-w-0 flex-1 items-center gap-2.5"
                  >
                    <UserAvatar
                      name={`${application.candidateFirstName} ${application.candidateLastName}`}
                      src={application.candidateAvatarUrl}
                      fallbackSrcs={application.candidateAvatarFallbackSrcs}
                      size="sm"
                    />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">
                        {application.candidateFirstName} {application.candidateLastName}
                      </span>
                      <span className="block truncate text-xs text-soft-ink">
                        {application.candidateHeadline ??
                          stageNameById.get(application.currentStageId) ??
                          application.candidateEmail}
                      </span>
                    </span>
                  </Link>

                  {application.aiSummary ? (
                    <p className="hidden max-w-md flex-1 truncate text-xs text-soft-ink lg:block">
                      {application.aiSummary}
                    </p>
                  ) : null}

                  <div className="flex shrink-0 items-center gap-2">
                    {application.evaluationHidden ? (
                      <span className="text-xs">
                        <HiddenScore compact />
                      </span>
                    ) : hasEvaluation ? (
                      <>
                        {meta ? (
                          <Badge className={cn("hidden text-[11px] sm:inline-flex", meta.className)}>
                            {t(meta.labelKey)}
                          </Badge>
                        ) : null}
                        <CompactScore
                          facts={
                            application.scoreFacts ?? {
                              score: application.aiScore,
                              evidenceCoverage: null,
                              evidenceCoverageBasis: null,
                            }
                          }
                          className="max-w-[7rem] flex-col items-end justify-end text-right text-sm sm:max-w-none sm:flex-row sm:items-baseline"
                        />
                      </>
                    ) : (
                      <Badge variant="outline" className="font-normal text-muted-foreground">
                        {t("notEvaluated")}
                      </Badge>
                    )}
                  </div>
                </div>
              );
            })}
            {rows.length < counts.active ? (
              <div className="flex justify-center px-3 py-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={loadingRows}
                  aria-busy={loadingRows || undefined}
                  onClick={() => loadRows(loadedPages() + 1)}
                >
                  {tPaging("showMore", { count: Math.min(PIPELINE_PAGE_SIZE, counts.active - rows.length) })}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {showOrder && scored > 0 ? (
          <p className="flex items-center gap-1.5 text-[12px] text-soft-ink">
            <FileText className="size-3.5 shrink-0" />
            {t("basisNote")}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
