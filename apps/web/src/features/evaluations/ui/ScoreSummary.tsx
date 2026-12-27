"use client";

import { useLocale, useTranslations } from "next-intl";

import { coverageMessageKey, type ScoreFacts } from "@/lib/evaluation/score-facts";
import { scoreBand } from "@/lib/evaluation/score-band";
import { cn } from "@/lib/utils";

/** Colour of a score. Coverage is never coloured: it is another metric. */
export function scoreTone(score: number | null | undefined) {
  if (score == null) return "text-muted-foreground";
  switch (scoreBand(score)) {
    case "strong":
      return "text-success-olive";
    case "good":
      return "text-[color-mix(in_oklab,var(--success-olive)_70%,var(--warning-clay))]";
    case "mixed":
      return "text-warning-clay";
    default:
      return "text-danger-rust";
  }
}

type Facts = Pick<ScoreFacts, "score" | "evidenceCoverage" | "evidenceCoverageBasis"> &
  Partial<ScoreFacts>;

function useSentences() {
  const t = useTranslations("features.evaluationView");
  const locale = useLocale();
  const coverage = (percent: number | null, basis: Facts["evidenceCoverageBasis"]) =>
    percent === null ? t("coverageNone") : t(coverageMessageKey(basis), { percent });
  const reviewedBy = (name: string | null | undefined, at: string) =>
    t("reviewedBy", {
      name: name ?? t("formerMember"),
      date: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(at)),
    });
  return { t, coverage, reviewedBy };
}

/** Both metrics, and the review when there is one, as one spoken sentence. */
export function useScoreSentence() {
  const { t, coverage, reviewedBy } = useSentences();
  return (facts: Facts) =>
    [
      facts.score === null ? t("noScore") : t("score", { score: facts.score }),
      coverage(facts.evidenceCoverage, facts.evidenceCoverageBasis),
      ...(facts.reviewedAt
        ? [
            facts.reviewedScore == null
              ? t("reviewedNoScore")
              : t("reviewedScore", { score: facts.reviewedScore }),
            coverage(facts.reviewedEvidenceCoverage ?? null, facts.evidenceCoverageBasis),
            reviewedBy(facts.reviewedByName, facts.reviewedAt),
          ]
        : []),
    ].join(". ");
}

/** For rows, cards and chips. Sighted users get the short form, screen readers the sentence. */
export function CompactScore({ facts, className }: { facts: Facts; className?: string }) {
  const t = useTranslations("features.evaluationView");
  const sentence = useScoreSentence()(facts);
  const reviewed = Boolean(facts.reviewedAt);
  const score = reviewed ? (facts.reviewedScore ?? null) : facts.score;
  const percent = reviewed ? (facts.reviewedEvidenceCoverage ?? null) : facts.evidenceCoverage;
  return (
    <span className={cn("inline-flex flex-wrap items-baseline gap-x-1.5 tabular-nums", className)} title={sentence}>
      <span aria-hidden="true" className={cn("font-semibold", scoreTone(score))}>
        {score === null
          ? t("noScore")
          : t(reviewed ? "compactReviewed" : "compactScore", { score })}
      </span>
      {percent === null ? null : (
        <span aria-hidden="true" className="text-muted-foreground">
          {t(facts.evidenceCoverageBasis === "criteria_with_quotes" ? "compactQuotes" : "compactCoverage", {
            percent,
          })}
        </span>
      )}
      <span className="sr-only">{sentence}</span>
    </span>
  );
}

/** The headline of the evaluation: score, coverage, why there is no score, and the review. */
export function ScoreSummary({ facts, missing = [] }: { facts: Facts; missing?: string[] }) {
  const { t, coverage, reviewedBy } = useSentences();
  return (
    <div className="space-y-1 text-sm">
      <p className={cn("font-semibold tabular-nums", scoreTone(facts.score))}>
        {facts.score === null ? t("noScore") : t("score", { score: facts.score })}
      </p>
      <p className="tabular-nums text-muted-foreground">
        {coverage(facts.evidenceCoverage, facts.evidenceCoverageBasis)}
      </p>
      {facts.score === null ? (
        <div className="text-muted-foreground">
          <p>{t("whyNoScore")}</p>
          {missing.length > 0 ? <p className="break-words">{t("missingFor", { list: missing.join(", ") })}</p> : null}
        </div>
      ) : null}
      {facts.reviewedAt ? (
        <div className="border-l-2 border-near-ink pl-2.5">
          <p className={cn("font-semibold tabular-nums", scoreTone(facts.reviewedScore))}>
            {facts.reviewedScore == null
              ? t("reviewedNoScore")
              : t("reviewedScore", { score: facts.reviewedScore })}
          </p>
          <p className="tabular-nums text-muted-foreground">
            {coverage(facts.reviewedEvidenceCoverage ?? null, facts.evidenceCoverageBasis)}
          </p>
          <p className="text-muted-foreground">{reviewedBy(facts.reviewedByName, facts.reviewedAt)}</p>
        </div>
      ) : null}
    </div>
  );
}

/** Shown in place of an evaluation the viewer may not see yet. */
export function HiddenScore({ compact = false }: { compact?: boolean }) {
  const t = useTranslations("features.evaluationView");
  return compact ? (
    <span className="text-muted-foreground" title={t("hidden")}>
      <span aria-hidden="true">{t("hiddenShort")}</span>
      <span className="sr-only">{t("hidden")}</span>
    </span>
  ) : (
    <p className="text-sm text-muted-foreground">{t("hidden")}</p>
  );
}
