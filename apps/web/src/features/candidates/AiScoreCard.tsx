"use client";

import { useSyncExternalStore, useTransition } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { FileText, RefreshCw } from "lucide-react";
import { toast } from "@/lib/notification-island/toast";

import { generateAiEvaluationAction } from "@/features/candidates/ai-actions";
import { withKeyLock } from "@/lib/client-mutex";
import type { CandidateAiEvaluationItem } from "@/features/candidates/data";
import { AiButton } from "@/components/ui/AiButton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { HarlyAILogoMark } from "@/components/ui/icons/HarlyAILogoMark";
import { RelativeTime } from "@/lib/date-hydration";
import { formatModelLabel } from "@/lib/ai/providers";
import { ProviderLogo } from "@/features/workspaces/provider-logos";
import { cn } from "@/lib/utils";
import { readVerdictStatus } from "@/lib/evaluation/projection";
import { scoreBand } from "@/lib/evaluation/score-band";
import { EvidenceView } from "@/features/evaluations/ui/EvidenceView";
import { EvaluationHistory } from "@/features/evaluations/ui/EvaluationHistory";
import { CompactScore, HiddenScore, ScoreSummary, scoreTone } from "@/features/evaluations/ui/ScoreSummary";
import { VerdictBadge } from "@/features/evaluations/ui/VerdictBadge";


const RECOMMENDATION_META = {
  strong_yes: { labelKey: "recommendations.strongYes", className: "bg-success-olive/12 text-success-olive" },
  yes: { labelKey: "recommendations.yes", className: "bg-success-olive/10 text-success-olive" },
  maybe: { labelKey: "recommendations.maybe", className: "bg-warning-clay/12 text-warning-clay" },
  no: { labelKey: "recommendations.no", className: "bg-danger-rust/10 text-danger-rust" },
  needs_information: { labelKey: "recommendations.needsInformation", className: "bg-muted text-muted-foreground" },
} as const;

/** Soft wash behind the score ring, matching its band. */
function scoreWash(score: number) {
  const band = scoreBand(score);
  if (band === "strong" || band === "good") return "bg-success-olive/10";
  if (band === "mixed") return "bg-warning-clay/10";
  return "bg-danger-rust/10";
}

/** Null / unverified scores render as an em dash — never a misleading red 0. */
function formatCriterionScore(score: number | null | undefined): string {
  if (score == null) return "—";
  return String(score);
}

/** Decorative: the score is written next to it, apart from the evidence coverage. */
function ScoreRing({ score, compact = false }: { score: number | null; compact?: boolean }) {
  // No score below the coverage floor: never draw it as 0.
  if (score === null) {
    return (
      <div aria-hidden="true" className={cn("grid shrink-0 place-items-center rounded-full text-muted-foreground", compact ? "size-12" : "size-16")}>
        —
      </div>
    );
  }
  const radius = compact ? 19 : 26;
  const circumference = 2 * Math.PI * radius;
  const box = compact ? 48 : 64;
  return (
    <div aria-hidden="true" className={cn("relative shrink-0 rounded-full", scoreWash(score), compact ? "size-12" : "size-16")}>
      <svg viewBox={`0 0 ${box} ${box}`} className={cn("-rotate-90", compact ? "size-12" : "size-16")}>
        <circle
          cx={box / 2}
          cy={box / 2}
          r={radius}
          fill="none"
          strokeWidth="5"
          className="stroke-muted"
        />
        <circle
          cx={box / 2}
          cy={box / 2}
          r={radius}
          fill="none"
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - score / 100)}
          className={cn("transition-[stroke-dashoffset] duration-700", scoreTone(score), "stroke-current")}
        />
      </svg>
      <span
        className={cn(
          "absolute inset-0 flex items-center justify-center font-semibold tabular-nums",
          compact ? "text-sm" : "text-base",
          scoreTone(score),
        )}
      >
        {score}
      </span>
    </div>
  );
}

/**
 * Applications being scored in this tab. The page has more than one
 * "Regenerate" control per application; while one runs, every control for that
 * application shows it as busy and further clicks are ignored instead of
 * queueing another evaluation.
 */
const scoringApplications = new Set<string>();
const scoringListeners = new Set<() => void>();

function setScoring(applicationId: string, scoring: boolean) {
  if (scoring) scoringApplications.add(applicationId);
  else scoringApplications.delete(applicationId);
  for (const listener of scoringListeners) listener();
}

function subscribeScoring(listener: () => void) {
  scoringListeners.add(listener);
  return () => {
    scoringListeners.delete(listener);
  };
}

function useIsScoring(applicationId: string) {
  return useSyncExternalStore(
    subscribeScoring,
    () => scoringApplications.has(applicationId),
    () => false,
  );
}

function GenerateButton({
  applicationId,
  hasEvaluation,
  aiConfigured,
  quiet = false,
}: {
  applicationId: string;
  hasEvaluation: boolean;
  aiConfigured: boolean;
  /** Footer placement: a small text button instead of the AI call-to-action. */
  quiet?: boolean;
}) {
  const t = useTranslations("features.candidates.AiScoreCard");
  const router = useRouter();
  const [isTransitionPending, startTransition] = useTransition();
  const isScoring = useIsScoring(applicationId);
  const isPending = isTransitionPending || isScoring;

  function run() {
    if (scoringApplications.has(applicationId)) return;
    setScoring(applicationId, true);
    startTransition(async () => {
      try {
        const result = await withKeyLock(`application:${applicationId}`, () =>
          generateAiEvaluationAction({ applicationId }),
        );
        if (!result.success) {
          toast.error(result.error);
          return;
        }
        if (result.unchanged) {
          toast.info(t("evaluationUpToDate"));
        } else if (result.aiLimitReached) {
          toast.warning(t("scoredAtLimit"));
        } else if (result.aiFellBack) {
          toast.warning(t("scoredWithRules"));
        } else {
          toast.success(aiConfigured ? t("aiEvaluationReady") : t("automaticEvaluationReady"));
        }
        (router as { refresh?: () => void }).refresh?.();
      } finally {
        setScoring(applicationId, false);
      }
    });
  }

  if (quiet) {
    return (
      <Button
        size="sm"
        variant="ghost"
        onClick={run}
        disabled={isPending}
        className="ml-auto h-7 gap-1.5 px-2 text-xs text-muted-foreground"
      >
        <RefreshCw className={cn("size-3.5", isPending && "animate-spin motion-reduce:animate-none")} />
        {isPending ? t("scoring") : t("regenerate")}
      </Button>
    );
  }

  return (
    <AiButton
      size="sm"
      variant={hasEvaluation ? "ghost" : "default"}
      onClick={run}
      loading={isPending}
      loadingText={t("scoringLoading")}
    >
      {hasEvaluation ? t("regenerate") : aiConfigured ? t("scoreWithAi") : t("evaluateAutomatically")}
    </AiButton>
  );
}

/** Version, staleness and review flags beside the recommendation. */
function EvaluationFlags({ evaluation }: { evaluation: CandidateAiEvaluationItem }) {
  const tv = useTranslations("features.evaluationView");
  const detail = evaluation.detail;
  const flag = "rounded-full border px-2 py-0.5 text-[11px] font-semibold";
  return (
    <>
      {detail?.version != null ? <span className={flag}>{tv("criteriaVersion", { version: detail.version })}</span> : null}
      {detail?.newerVersion != null ? <span className={cn(flag, "border-dashed")}>{tv("olderCriteria", { version: detail.newerVersion })}</span> : null}
      {evaluation.materialChanged ? <span className={cn(flag, "border-dashed")}>{tv("materialChanged")}</span> : null}
      {evaluation.resumeChanged && !evaluation.materialChanged ? (
        <span className={cn(flag, "border-dashed")}>{tv("resumeChanged")}</span>
      ) : null}
      {evaluation.requiresHumanReview && !evaluation.reviewedAt ? (
        <span className={cn(flag, "border-dashed")}>{tv("needsReview")}</span>
      ) : null}
    </>
  );
}

/** Top 2 highlights for the condensed card: strengths first, then gaps, then a
 * one-line summary fallback so the condensed card never renders empty. */
function topHighlights(evaluation: CandidateAiEvaluationItem): string[] {
  const picks = [...evaluation.strengths, ...evaluation.gaps].slice(0, 2);
  if (picks.length > 0) return picks;
  return evaluation.summary ? [evaluation.summary] : [];
}

export function AiScoreCard({
  applications,
  evaluations,
  aiConfigured,
  variant = "full",
  onViewDetailsAction,
  canGenerate = true,
  hiddenApplicationIds = [],
}: {
  applications: Array<{ id: string; jobTitle: string }>;
  evaluations: CandidateAiEvaluationItem[];
  aiConfigured: boolean;
  /** "condensed" = score + verdict + top bullets, no scroll (Profile tab).
   * "full" = criteria bars + evidence + strengths/gaps (Evaluation tab). */
  variant?: "full" | "condensed";
  /** Condensed only , jumps the caller to the full breakdown (Evaluation tab). */
  onViewDetailsAction?: () => void;
  /** Whether the viewer may run or review the evaluation (the server re-checks `collab:write`). */
  canGenerate?: boolean;
  /** Evaluations blind feedback keeps from this viewer. */
  hiddenApplicationIds?: string[];
}) {
  const t = useTranslations("features.candidates.AiScoreCard");
  const tv = useTranslations("features.evaluationView");
  const messages = useTranslations();
  const tSupport = useTranslations("features.evaluationSupport");
  if (applications.length === 0) return null;

  const byApplication = new Map(evaluations.map((e) => [e.applicationId, e]));
  const hidden = new Set(hiddenApplicationIds);
  const hiddenCard = (application: { id: string; jobTitle: string }) => (
    <Card key={application.id}>
      <CardContent className="space-y-1">
        <p className="text-sm font-medium">{application.jobTitle}</p>
        <HiddenScore />
      </CardContent>
    </Card>
  );

  if (variant === "condensed") {
    return (
      <div className="space-y-2">
        {applications.map((application) => {
          const evaluation = byApplication.get(application.id);

          if (hidden.has(application.id)) return hiddenCard(application);
          if (!evaluation) {
            return (
              <Card key={application.id} className="gap-0 py-0">
                <CardContent className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="flex min-w-0 flex-1 basis-56 items-center gap-2.5">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                      <HarlyAILogoMark className="size-4" />
                    </span>
                    <p className="text-sm text-muted-foreground">
                      {t("noEvaluationForJob", { job: application.jobTitle })}
                    </p>
                  </div>
                  {canGenerate ? (
                    <GenerateButton applicationId={application.id} hasEvaluation={false} aiConfigured={aiConfigured} />
                  ) : null}
                </CardContent>
              </Card>
            );
          }

          const meta = RECOMMENDATION_META[evaluation.recommendation];
          const highlights = topHighlights(evaluation);

          return (
            <Card key={application.id} className="gap-0 py-0">
              <CardContent className="flex items-center gap-3 px-4 py-3">
                <ScoreRing score={evaluation.score} compact />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-sm font-semibold">{application.jobTitle}</p>
                    <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", meta.className)}>
                      {t(meta.labelKey)}
                    </span>
                  </div>
                  <CompactScore facts={evaluation} className="text-xs" />
                  {highlights.length > 0 ? (
                    <ul className="mt-1 space-y-0.5">
                      {highlights.map((item) => (
                        <li key={item} className="flex gap-1.5 text-xs text-muted-foreground">
                          <span className="mt-1.5 size-1 shrink-0 rounded-full bg-current opacity-60" />
                          <span className="line-clamp-1">{item}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
                {onViewDetailsAction ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="shrink-0 text-muted-foreground"
                    onClick={onViewDetailsAction}
                  >
                    {t("viewDetails")}
                  </Button>
                ) : null}
              </CardContent>
            </Card>
          );
        })}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {applications.map((application) => {
        const evaluation = byApplication.get(application.id);

        if (hidden.has(application.id)) return hiddenCard(application);
        if (!evaluation) {
          return (
            <Card key={application.id}>
              <CardContent className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span className="flex size-9 items-center justify-center rounded-lg bg-primary/10">
                    <HarlyAILogoMark className="size-4.5" />
                  </span>
                  <div>
                    <p className="text-sm font-medium">{application.jobTitle}</p>
                    <p className="text-sm text-muted-foreground">
                      {t("noEvaluation")}
                    </p>
                  </div>
                </div>
                {canGenerate ? (
                  <GenerateButton
                    applicationId={application.id}
                    hasEvaluation={false}
                    aiConfigured={aiConfigured}
                  />
                ) : null}
              </CardContent>
            </Card>
          );
        }

        const meta = RECOMMENDATION_META[evaluation.recommendation];

        return (
          <Card key={application.id}>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 items-start gap-3.5">
                  <ScoreRing score={evaluation.score} />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-semibold [overflow-wrap:anywhere]">{application.jobTitle}</p>
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 text-xs font-semibold",
                          meta.className,
                        )}
                      >
                        {t(meta.labelKey)}
                      </span>
                      <EvaluationFlags evaluation={evaluation} />
                    </div>
                    <div className="mt-1">
                      <ScoreSummary
                        facts={evaluation}
                        missing={(evaluation.detail?.criteria.length
                          ? evaluation.detail.criteria
                          : evaluation.criteria
                        )
                          .filter((criterion) => criterion.status === "insufficient_evidence")
                          .map((criterion) => criterion.label)}
                      />
                    </div>
                    <p className="mt-2 max-w-xl text-sm leading-6 text-muted-foreground [overflow-wrap:anywhere]">
                      {evaluation.summary}
                    </p>
                  </div>
                </div>
              </div>

              {evaluation.detail?.inputWarnings.length ? (
                <div className="space-y-1 rounded-[var(--radius-inner)] border border-dashed border-warning-clay p-3 text-xs">
                  <p className="font-semibold">{tv("resumeWarning")}</p>
                  {evaluation.detail.inputWarnings.map((warning) => (
                    <p key={`${warning.kind}:${warning.excerpt}`} className="text-muted-foreground [overflow-wrap:anywhere]">
                      {messages.has(`features.evaluationSupport.warnings.kinds.${warning.kind}`)
                        ? `${messages(`features.evaluationSupport.warnings.kinds.${warning.kind}`)}: `
                        : ""}
                      {warning.excerpt}
                    </p>
                  ))}
                </div>
              ) : null}

              {evaluation.detail && !evaluation.detail.reviewable ? (
                <p className="text-xs text-muted-foreground">{tv("notPublished")}</p>
              ) : null}
              {evaluation.detail?.criteriaWithheld ? (
                <p className="text-xs text-muted-foreground">{tv("criteriaWithheld")}</p>
              ) : null}

              {evaluation.detail?.criteria.length ? (
                <EvidenceView
                  applicationId={application.id}
                  detail={evaluation.detail}
                  canReview={canGenerate}
                />
              ) : null}

              {!evaluation.detail?.criteria.length && evaluation.criteria.length > 0 ? (
                <div className="grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
                  {evaluation.criteria.map((criterion) => (
                    <div key={criterion.label}>
                      <div className="flex items-baseline justify-between gap-2">
                        <p className="text-[13px] font-medium">{criterion.label}</p>
                        <span className="flex items-center gap-2">
                          {criterion.status ? (
                            <VerdictBadge status={readVerdictStatus(criterion.status)} />
                          ) : null}
                          {criterion.disqualifier ? (
                            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground">
                              {t("disqualifier")}
                            </span>
                          ) : null}
                          {criterion.matchMethod === "semantic_assist" ? (
                            <span className="rounded-full bg-clay/15 px-2 py-0.5 text-[11px] font-semibold text-clay">
                              {t("semanticMatch")}
                            </span>
                          ) : null}
                          <span
                            className={cn(
                              "text-xs font-semibold tabular-nums",
                              scoreTone(criterion.score),
                            )}
                          >
                            {formatCriterionScore(criterion.score)}
                          </span>
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                        <div
                          className={cn(
                            "h-full rounded-full bg-current transition-[width] duration-700",
                            scoreTone(criterion.score),
                            criterion.score == null && "opacity-40",
                          )}
                          style={{ width: `${criterion.score == null ? 0 : criterion.score}%` }}
                        />
                      </div>
                      {criterion.evidence ? (
                        <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                          {criterion.evidence}
                        </p>
                      ) : null}
                      {criterion.support ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {criterion.status === "insufficient_evidence"
                            ? `${tSupport("notCounted", { quote: criterion.support.quote })} `
                            : null}
                          {tSupport(`reasons.${criterion.support.reason}`)}
                        </p>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}

              {evaluation.impactHighlights.length > 0 ? (
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {t("quantifiedEvidence")}
                  </p>
                  <ul className="mt-2 space-y-1.5">
                    {evaluation.impactHighlights.map((item) => (
                      <li key={item.text} className="flex gap-2 text-sm">
                        <span className="mt-2 size-1.5 shrink-0 rounded-full bg-muted-foreground/40" />
                        <span>
                          {item.text}{" "}
                          <span className="text-xs tabular-nums text-muted-foreground">
                            {item.metrics.map((metric) => metric.rawText).join(" · ")}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {evaluation.strengths.length > 0 || evaluation.gaps.length > 0 ? (                <div className="grid gap-4 sm:grid-cols-2">
                  {evaluation.strengths.length > 0 ? (
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wide text-primary">
                        {t("strengths")}
                      </p>
                      <ul className="mt-2 space-y-1.5">
                        {evaluation.strengths.map((item) => (
                          <li key={item} className="flex gap-2 text-sm">
                            <span className="mt-2 size-1.5 shrink-0 rounded-full bg-primary/60" />
                            {item}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {evaluation.gaps.length > 0 ? (
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wide text-clay">
                        {t("gaps")}
                      </p>
                      <ul className="mt-2 space-y-1.5">
                        {evaluation.gaps.map((item) => (
                          <li key={item} className="flex gap-2 text-sm">
                            <span className="mt-2 size-1.5 shrink-0 rounded-full bg-clay/60" />
                            {item}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {evaluation.aiLimited ? (
                <p className="text-[13px] leading-5 text-warning-clay">{t("limitedByAiLimit")}</p>
              ) : null}

              {evaluation.detail ? <EvaluationHistory detail={evaluation.detail} /> : null}

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-3 text-xs text-muted-foreground">
                <Badge variant="outline" className="gap-1.5 font-normal">
                  <ProviderLogo id={evaluation.provider} className="size-3.5" />
                  {evaluation.source === "rules"
                    ? t("harlyAlgorithm", { model: evaluation.modelId || "rules-v4" })
                    : formatModelLabel(evaluation.modelId)}
                </Badge>
                <span className="inline-flex items-center gap-1">
                  <FileText className="size-3.5" />
                  {evaluation.usedResume
                    ? t("basedOnResume")
                    : t("profileOnly")}
                </span>
                <span>
                  {t.rich("updated", { time: () => <RelativeTime value={evaluation.updatedAt} /> })}
                </span>
                {evaluation.criteria.length > 0 ? (
                  <span>
                    {t("criteriaWithEvidence", {
                      backed: evaluation.criteria.filter((criterion) => criterion.evidence?.trim()).length,
                      total: evaluation.criteria.length,
                    })}
                  </span>
                ) : null}
                {canGenerate ? (
                  <GenerateButton applicationId={application.id} hasEvaluation aiConfigured={aiConfigured} quiet />
                ) : null}
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
