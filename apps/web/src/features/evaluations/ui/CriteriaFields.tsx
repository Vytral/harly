"use client";

import { useId, type KeyboardEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { Textarea } from "@/components/ui/textarea";
import type { ScorecardCriteria, ScorecardCriterion } from "@/features/evaluations/scorecard-criteria";
import {
  MAX_SCORECARD_NOTE_LENGTH,
  SCORECARD_RATINGS,
} from "@/features/evaluations/scorecard-entries";
import { cn } from "@/lib/utils";

import type { Assessment } from "./use-scorecard-setup";

type Change = (key: string, next: Partial<Assessment>) => void;

/** What an interview kit adds to the rows: its order and what to ask. */
export type CriteriaPlan = {
  /** Criteria this interview covers; the others follow under `otherHeading`. */
  order: string[];
  detail: (key: string) => ReactNode;
  otherHeading: string;
};

/** One row per criterion: how strong the evidence was, and the evidence. */
export function CriteriaFields({
  criteria,
  assessments,
  onChange,
  plan,
}: {
  criteria: ScorecardCriteria;
  assessments: Record<string, Assessment>;
  onChange: Change;
  plan?: CriteriaPlan;
}) {
  const t = useTranslations("features.scorecardCriteria");
  const planned = plan
    ? plan.order.flatMap((key) => criteria.items.filter((item) => item.key === key))
    : criteria.items;
  const others = plan ? criteria.items.filter((item) => !plan.order.includes(item.key)) : [];
  const row = (criterion: ScorecardCriterion) => (
    <Criterion
      key={criterion.key}
      criterion={criterion}
      value={assessments[criterion.key] ?? { note: "" }}
      onChange={onChange}
      detail={plan?.detail(criterion.key)}
      openGuidance={Boolean(plan)}
    />
  );
  return (
    <div className="space-y-3">
      <div>
        <p className="text-small font-medium text-near-ink">
          {t("heading", { version: criteria.version })}
        </p>
        <p className="text-xs text-muted-foreground">{t("help")}</p>
        {criteria.withheld ? <p className="mt-1 text-xs text-muted-foreground">{t("withheld")}</p> : null}
      </div>
      {planned.map(row)}
      {plan && others.length > 0 ? (
        <>
          <p className="pt-2 text-small font-medium text-near-ink">{plan.otherHeading}</p>
          {others.map(row)}
        </>
      ) : null}
    </div>
  );
}

function Criterion({
  criterion,
  value,
  onChange,
  detail,
  openGuidance,
}: {
  criterion: ScorecardCriterion;
  value: Assessment;
  onChange: Change;
  detail?: ReactNode;
  openGuidance?: boolean;
}) {
  const t = useTranslations("features.scorecardCriteria");
  const name = useId();
  const noteId = useId();
  const anchors = Object.entries(criterion.anchors ?? {}).sort(([a], [b]) => a.localeCompare(b));

  /** 1 to 4 rate, 0 goes back to "did not assess"; arrows move as radios do. */
  function onKeyDown(event: KeyboardEvent) {
    if (event.metaKey || event.ctrlKey || event.altKey || !/^[0-4]$/.test(event.key)) return;
    event.preventDefault();
    // A review session binds the number keys to the overall rating.
    event.stopPropagation();
    onChange(criterion.key, { rating: event.key === "0" ? undefined : Number(event.key) });
  }

  return (
    <fieldset className="min-w-0 space-y-2 rounded-[var(--radius-inner)] bg-card-inset p-3">
      <legend className="float-left mb-2 w-full text-body font-medium break-words hyphens-auto text-near-ink">
        {criterion.label}
      </legend>
      {criterion.guidance || anchors.length > 0 ? (
        <details open={openGuidance} className="clear-both text-xs text-muted-foreground">
          <summary className="cursor-pointer rounded outline-none focus-visible:ring-2 focus-visible:ring-near-ink">
            {t("lookFor")}
          </summary>
          {criterion.guidance ? (
            <p className="mt-1 whitespace-pre-line break-words">{criterion.guidance}</p>
          ) : null}
          {anchors.map(([rating, text]) => (
            <p key={rating} className="mt-1 break-words">
              <span className="font-medium">{t(`ratings.${rating}`)}:</span> {text}
            </p>
          ))}
        </details>
      ) : null}
      {detail ? <div className="clear-both space-y-2">{detail}</div> : null}
      <div className="clear-both flex flex-wrap gap-1.5" onKeyDown={onKeyDown}>
        {[undefined, ...SCORECARD_RATINGS].map((rating) => (
          <label
            key={rating ?? 0}
            className={cn(
              "cursor-pointer rounded-full border px-3 py-1.5 text-xs font-medium has-focus-visible:ring-2 has-focus-visible:ring-near-ink",
              value.rating === rating
                ? "border-near-ink bg-near-ink text-pure-snow"
                : "border-mist-border bg-card text-soft-ink hover:text-near-ink",
            )}
          >
            <input
              type="radio"
              className="sr-only"
              name={name}
              checked={value.rating === rating}
              onChange={() => onChange(criterion.key, { rating })}
            />
            {t(`ratings.${rating ?? 0}`)}
          </label>
        ))}
      </div>
      <label htmlFor={noteId} className="sr-only">
        {t("evidenceFor", { criterion: criterion.label })}
      </label>
      <Textarea
        id={noteId}
        value={value.note}
        maxLength={MAX_SCORECARD_NOTE_LENGTH}
        onChange={(event) => onChange(criterion.key, { note: event.target.value })}
        placeholder={t("evidencePlaceholder")}
        className="min-h-16 bg-card"
      />
    </fieldset>
  );
}
