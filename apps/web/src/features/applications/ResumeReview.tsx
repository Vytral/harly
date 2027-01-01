"use client";

import { useId, useState } from "react";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";

import type { DraftTextField } from "./drafts/content";
import type { ResumeReviewData } from "./resume-review";

export type AcceptedResume = {
  fields: Partial<Record<DraftTextField, string>>;
  skills: string[];
  experienceYears?: number;
};

const buttonClass =
  "inline-flex min-h-11 items-center justify-center rounded-lg px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--board-primary)]";
const chipClass =
  "inline-flex min-h-9 max-w-full items-center gap-1 rounded-full bg-zinc-100 pl-3 text-xs font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300";
const removeClass =
  "inline-flex size-9 shrink-0 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-[color:var(--board-primary)]";

/**
 * What was read from the resume, shown before any of it goes into the form.
 * Every value can be edited or left out.
 */
export function ResumeReview({
  review,
  label,
  onAccept,
  onDiscard,
}: {
  review: ResumeReviewData;
  label: (field: DraftTextField) => string;
  onAccept: (accepted: AcceptedResume) => void;
  onDiscard: () => void;
}) {
  const t = useTranslations("features.applications.drafts.review");
  const id = useId();
  const [values, setValues] = useState(() =>
    Object.fromEntries(review.proposals.map((p) => [p.field, p.value])),
  );
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [skills, setSkills] = useState(review.skills);
  const [years, setYears] = useState(review.experienceYears);

  function accept() {
    onAccept({
      fields: Object.fromEntries(
        review.proposals
          .filter((p) => !excluded.has(p.field) && values[p.field]?.trim())
          .map((p) => [p.field, values[p.field]!.trim()]),
      ),
      skills,
      experienceYears: years,
    });
  }

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="mt-3 space-y-3 rounded-lg border border-zinc-200 p-4 text-left dark:border-zinc-800"
      // Enter in one of these boxes must not send the application.
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target instanceof HTMLInputElement) event.preventDefault();
      }}
    >
      <div>
        <h3 id={`${id}-title`} className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          {t("title")}
        </h3>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          {t(review.readBy === "ai" ? "readByAi" : "readByRules")}
        </p>
      </div>
      {review.proposals.map(({ field }) => (
        <div key={field} className="flex items-start gap-3">
          <input
            type="checkbox"
            checked={!excluded.has(field)}
            aria-label={t("use", { field: label(field) })}
            onChange={(event) =>
              setExcluded((current) => {
                const next = new Set(current);
                if (event.target.checked) next.delete(field);
                else next.add(field);
                return next;
              })
            }
            className="mt-9 size-5 shrink-0 accent-[var(--board-primary)]"
          />
          <label className="block min-w-0 flex-1 text-sm font-medium text-zinc-800 dark:text-zinc-200">
            {label(field)}
            <input
              type="text"
              value={values[field] ?? ""}
              disabled={excluded.has(field)}
              onChange={(event) => setValues((current) => ({ ...current, [field]: event.target.value }))}
              className="mt-1 h-11 w-full rounded-md border border-input bg-card px-3 text-base text-foreground disabled:opacity-50 sm:text-sm"
            />
          </label>
        </div>
      ))}
      {review.kept.length > 0 ? (
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          {t("kept", { fields: review.kept.map(label).join(", ") })}
        </p>
      ) : null}
      {skills.length > 0 || years !== undefined ? (
        <div className="space-y-2">
          <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">{t("alsoSent")}</p>
          <ul className="flex flex-wrap gap-2">
            {years !== undefined ? (
              <li className={chipClass}>
                <span className="break-words">{t("years", { years })}</span>
                <button type="button" className={removeClass} aria-label={t("remove", { value: t("years", { years }) })} onClick={() => setYears(undefined)}>
                  <X className="size-3.5" aria-hidden />
                </button>
              </li>
            ) : null}
            {skills.map((skill) => (
              <li key={skill} className={chipClass}>
                <span className="break-all">{skill}</span>
                <button type="button" className={removeClass} aria-label={t("remove", { value: skill })} onClick={() => setSkills((current) => current.filter((s) => s !== skill))}>
                  <X className="size-3.5" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={accept}
          className={`${buttonClass} text-[var(--board-primary-contrast)]`}
          style={{ backgroundColor: "var(--board-primary)" }}
        >
          {t("accept")}
        </button>
        <button
          type="button"
          onClick={onDiscard}
          className={`${buttonClass} border border-zinc-200 text-zinc-700 dark:border-zinc-700 dark:text-zinc-300`}
        >
          {t("discard")}
        </button>
      </div>
    </section>
  );
}
