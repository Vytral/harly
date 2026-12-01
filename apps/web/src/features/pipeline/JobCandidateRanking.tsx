"use client";

import Link from "next/link";
import { useMemo, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown as CaretDown, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "@/lib/notification-island/toast";

import { bulkGenerateAiEvaluationsForJobAction } from "@/features/candidates/ai-actions";
import type { PipelineApplication, PipelineStage } from "@/features/pipeline/data";
import { Badge } from "@/components/ui/badge";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { RULES_EVALUATION_VERSION } from "@/lib/evaluation/version";
import { cn } from "@/lib/utils";
import { scoreBand } from "@/lib/evaluation/score-band";

const RECOMMENDATION_META = {
  strong_yes: { labelKey: "recommendationStrongYes", className: "bg-sage-wash text-success-olive" },
  yes: { labelKey: "recommendationYes", className: "bg-sage-wash text-success-olive" },
  maybe: { labelKey: "recommendationMaybe", className: "bg-warning/10 text-warning" },
  no: { labelKey: "recommendationNo", className: "bg-destructive/10 text-destructive" },
} as const;

function subscribeToStorage(onChange: () => void) {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function needsEvaluation(application: PipelineApplication) {
  return (
    application.aiScore == null ||
    (application.evaluationSource === "rules" &&
      application.evaluationEngineVersion?.split(":")[0] !== RULES_EVALUATION_VERSION)
  );
}

function scoreTone(score: number) {
  switch (scoreBand(score)) {
    case "strong":
      return "text-success-olive";
    case "good":
      return "text-[color-mix(in_oklab,var(--success-olive)_70%,var(--warning-clay))]";
    case "mixed":
      return "text-warning-clay";
    default:
      return "text-destructive";
  }
}

type JobCandidateRankingProps = {
  jobId: string;
  jobTitle: string;
  applications: PipelineApplication[];
  stages: PipelineStage[];
  aiConfigured: boolean;
};

export function JobCandidateRanking({
  jobId,
  jobTitle,
  applications,
  stages,
  aiConfigured,
}: JobCandidateRankingProps) {
  const router = useRouter();
  const t = useTranslations("features.pipeline.JobCandidateRanking");
  const [ranking, setRanking] = useState(false);
  const [showOrder, setShowOrder] = useState(false);
  const dismissKey = `harly.pipeline.suggestedOrder.dismissed.${jobId}`;
  // How many were unrated when the line was dismissed; null = not dismissed.
  // Read after hydration (the server never knows), kept in this browser only.
  const storedDismissal = useSyncExternalStore(
    subscribeToStorage,
    () => readStorage(dismissKey),
    () => null,
  );
  const [dismissedNow, setDismissedNow] = useState<number | null>(null);
  const dismissedAt = dismissedNow ?? (storedDismissal === null ? null : Number(storedDismissal));
  const stageNameById = useMemo(
    () => new Map(stages.map((stage) => [stage.id, stage.name])),
    [stages],
  );
  const activeApplications = useMemo(
    () =>
      applications
        .filter((application) => application.status === "active")
        .slice()
        .sort((first, second) => {
          const firstScore = first.aiScore ?? -1;
          const secondScore = second.aiScore ?? -1;
          return secondScore - firstScore;
        }),
    [applications],
  );
  const scored = activeApplications.filter((application) => !needsEvaluation(application)).length;
  const unscored = activeApplications.filter(needsEvaluation).length;
  const scoredRankById = useMemo(
    () =>
      new Map(
        activeApplications
          .filter((application) => !needsEvaluation(application))
          .map((application, index) => [application.id, index + 1]),
      ),
    [activeApplications],
  );

  function dismiss() {
    setShowOrder(false);
    setDismissedNow(unscored);
    try {
      window.localStorage.setItem(dismissKey, String(unscored));
    } catch {
      // Storage unavailable (private window): the line hides for this visit only.
    }
  }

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
  if (activeApplications.length === 0) return null;

  // Dismissed per job, until more applications are waiting for a rating.
  const visible = dismissedAt === null || unscored > dismissedAt || showOrder;
  if (!visible) return null;

  return (
    <section aria-label={t("heading")} className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-soft-ink">
        <span>
          {unscored === 0
            ? t("allRated", { count: scored })
            : t("notRatedYet", { unscored, total: activeApplications.length, jobTitle })}
        </span>
        {unscored === 0 ? null : (
          <button
            type="button"
            onClick={rankUnscored}
            disabled={ranking}
            className="rounded-sm font-medium text-near-ink underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-near-ink disabled:opacity-60"
          >
            {ranking ? t("evaluating") : aiConfigured ? t("rateTheRest") : t("evaluateTheRest")}
          </button>
        )}
        <button
          type="button"
          onClick={() => setShowOrder((value) => !value)}
          aria-expanded={showOrder}
          className="inline-flex items-center gap-1 rounded-sm font-medium text-near-ink underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-near-ink"
        >
          <CaretDown
            aria-hidden
            className={cn("size-3.5 transition-transform duration-200", !showOrder && "-rotate-90")}
          />
          {showOrder ? t("hideSuggestedOrder") : t("showSuggestedOrder")}
        </button>
        <button
          type="button"
          onClick={dismiss}
          aria-label={t("dismiss")}
          title={t("dismiss")}
          className="ml-auto inline-flex size-7 items-center justify-center rounded-full text-soft-ink outline-none transition-colors hover:bg-row-wash hover:text-near-ink focus-visible:ring-2 focus-visible:ring-near-ink"
        >
          <X aria-hidden className="size-4" />
        </button>
      </div>

        {showOrder ? (
          <div className="divide-y divide-hairline overflow-hidden rounded-[var(--radius-card)] bg-pure-snow shadow-[var(--shadow-card)]">
            {activeApplications.map((application) => {
              const recommendation = application.aiRecommendation;
              const meta = recommendation
                ? RECOMMENDATION_META[recommendation]
                : null;
              const hasEvaluation = application.aiScore != null && !needsEvaluation(application);

              return (
                <div
                  key={application.id}
                  className="flex items-center gap-3 px-3 py-3 transition-colors hover:bg-row-wash/60 sm:px-4"
                >
                  <span className="w-5 shrink-0 text-center text-xs font-semibold tabular-nums text-soft-ink">
                    {hasEvaluation ? scoredRankById.get(application.id) : "–"}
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
                    {hasEvaluation && application.aiScore != null ? (
                      <>
                        {meta ? (
                          <Badge className={cn("hidden text-[11px] sm:inline-flex", meta.className)}>
                            {t(meta.labelKey)}
                          </Badge>
                        ) : null}
                        <span
                          className={cn(
                            "text-base font-semibold tabular-nums",
                            scoreTone(application.aiScore),
                          )}
                          title={t("scoreTitle", { source: application.evaluationSource === "rules" ? t("scoreSourceRules", { version: application.evaluationEngineVersion ?? "rules" }) : t("automaticEvaluation"), basis: application.aiUsedResume ? t("basedOnResume") : t("profileOnly") })}
                        >
                          {application.aiScore}
                        </span>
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
          </div>
        ) : null}

        {showOrder && scored > 0 ? (
          <p className="text-caption text-soft-ink">{t("basisNote")}</p>
        ) : null}
    </section>
  );
}
