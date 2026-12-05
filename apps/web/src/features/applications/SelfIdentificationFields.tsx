"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";

import {
  DECLINED,
  SELF_ID_CONSENT_FIELD,
  selfIdFieldName,
  type SelfIdForm,
  type SelfIdQuestion,
} from "@/features/compliance/self-id-form";
import { cn } from "@/lib/utils";

/** Options beyond this many read better as a dropdown (UK ethnic groups). */
const DROPDOWN_FROM = 8;

/**
 * Voluntary self-identification on the public application form, drawn with
 * the form's own section, radio and select styles. Every question can be
 * skipped or answered "I don't wish to answer"; the answers are posted with
 * the form but stored apart from the application (see features/compliance).
 */
export function SelfIdentificationFields({
  form,
  companyName,
  errors,
  onChange,
  flat,
  cardClassName,
  inputClassName,
}: {
  form: SelfIdForm;
  companyName: string;
  errors: Record<string, string[]>;
  onChange: (field: string) => void;
  /** Ashby and Join draw sections without a card. */
  flat: boolean;
  cardClassName: string;
  inputClassName: string;
}) {
  const t = useTranslations("features.applications.applyForm.selfId");
  const locale = useLocale();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [consent, setConsent] = useState(false);
  const shares = Object.values(answers).some((value) => value && value !== DECLINED);

  function set(question: SelfIdQuestion, value: string) {
    setAnswers((current) => ({ ...current, [question.key]: value }));
    onChange(selfIdFieldName(question.key));
    onChange(SELF_ID_CONSENT_FIELD);
  }

  const header = (
    <div
      className={cn(
        "flex items-center justify-between gap-3 border-b",
        flat ? "border-zinc-200 pb-2.5 dark:border-zinc-800" : "border-zinc-100 pb-4 dark:border-zinc-800",
      )}
    >
      <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">{t("title")}</h2>
      <span className="rounded-full border border-zinc-200 px-2 py-0.5 text-xs font-medium text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
        {t("optional")}
      </span>
    </div>
  );

  const body = (
    <div className={cn("space-y-5", !flat && "mt-5")}>
      <div className="space-y-2 text-sm text-zinc-600 dark:text-zinc-400">
        <p>{t("intro", { company: companyName })}</p>
        <ul className="list-disc space-y-1 pl-5 text-[13px]">
          <li>{t("pointVoluntary")}</li>
          <li>{t("pointSeparate")}</li>
          <li>{t("pointAggregate")}</li>
        </ul>
        {form.officialWording && !locale.startsWith("en") ? (
          <p className="text-[13px]">{t("officialEnglish")}</p>
        ) : null}
      </div>

      {form.questions.map((question) => {
        const field = selfIdFieldName(question.key);
        const value = answers[question.key] ?? "";
        const fieldErrors = errors[field];
        const errorId = `${field}-error`;
        return (
          <div key={question.key}>
            <p id={`${field}-label`} className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
              {question.label}
            </p>
            {question.definitions?.length ? (
              <details className="mt-1 text-[13px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                <summary className="cursor-pointer font-medium text-[var(--board-primary)]">
                  {t("definitions")}
                </summary>
                <div className="mt-2 space-y-2">
                  {question.definitions.map((definition) => (
                    <p key={definition}>{definition}</p>
                  ))}
                </div>
              </details>
            ) : null}
            {question.options.length >= DROPDOWN_FROM ? (
              <select
                id={field}
                name={field}
                value={value}
                aria-labelledby={`${field}-label`}
                aria-describedby={fieldErrors ? errorId : undefined}
                aria-invalid={fieldErrors ? true : undefined}
                onChange={(event) => set(question, event.target.value)}
                className={`${inputClassName} mt-1.5`}
              >
                <option value="">{t("choose")}</option>
                {groupOptions(question).map(({ group, options }) =>
                  group ? (
                    <optgroup key={group} label={group}>
                      {options.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </optgroup>
                  ) : (
                    options.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))
                  ),
                )}
                <option value={DECLINED}>{t("decline")}</option>
              </select>
            ) : (
              <fieldset
                className="mt-2 space-y-2"
                aria-describedby={fieldErrors ? errorId : undefined}
                aria-invalid={fieldErrors ? true : undefined}
              >
                <legend className="sr-only">{question.label}</legend>
                {[
                  ...question.options,
                  { value: DECLINED, label: t("decline"), description: undefined },
                ].map((option) => (
                  <label
                    key={option.value}
                    className="flex cursor-pointer items-start gap-3 rounded-md border border-zinc-200 px-3 py-2.5 text-sm dark:border-zinc-700"
                  >
                    <input
                      type="radio"
                      name={field}
                      value={option.value}
                      checked={value === option.value}
                      onChange={() => set(question, option.value)}
                      className="mt-1 accent-[var(--board-primary)]"
                    />
                    <span>
                      <span
                        className={cn(
                          "block",
                          option.value === DECLINED ? "text-zinc-500 dark:text-zinc-400" : "font-medium",
                        )}
                      >
                        {option.label}
                      </span>
                      {option.description ? (
                        <span className="mt-0.5 block text-sm text-zinc-500 dark:text-zinc-400">
                          {option.description}
                        </span>
                      ) : null}
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
            {fieldErrors?.length ? (
              <p id={errorId} className="mt-1.5 text-xs text-red-500">
                {fieldErrors[0]}
              </p>
            ) : null}
          </div>
        );
      })}

      <div>
        <label
          className={cn(
            "flex cursor-pointer items-start gap-3 text-sm leading-relaxed",
            shares ? "text-zinc-800 dark:text-zinc-200" : "text-zinc-500 dark:text-zinc-400",
          )}
        >
          <input
            type="checkbox"
            name={SELF_ID_CONSENT_FIELD}
            value="true"
            checked={consent}
            onChange={(event) => {
              setConsent(event.target.checked);
              onChange(SELF_ID_CONSENT_FIELD);
            }}
            aria-describedby={errors[SELF_ID_CONSENT_FIELD] ? `${SELF_ID_CONSENT_FIELD}-error` : undefined}
            className="mt-0.5 size-4 shrink-0 rounded accent-[var(--board-primary)]"
          />
          <span>{t("consent", { company: companyName })}</span>
        </label>
        {errors[SELF_ID_CONSENT_FIELD]?.length ? (
          <p id={`${SELF_ID_CONSENT_FIELD}-error`} className="mt-1.5 text-xs text-red-500">
            {errors[SELF_ID_CONSENT_FIELD][0]}
          </p>
        ) : null}
      </div>

      {form.sources.length > 0 ? (
        <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
          {t("sources")}{" "}
          {form.sources.map((source, index) => (
            <span key={source.url}>
              {index > 0 ? "; " : null}
              <a
                href={source.url}
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2 hover:text-zinc-800 dark:hover:text-zinc-200"
              >
                {source.label}
              </a>
            </span>
          ))}
        </p>
      ) : null}
    </div>
  );

  return (
    <section id="apply-self-id" className={flat ? "space-y-5" : cardClassName}>
      {header}
      {body}
    </section>
  );
}

function groupOptions(question: SelfIdQuestion) {
  const groups: Array<{ group?: string; options: SelfIdQuestion["options"] }> = [];
  for (const option of question.options) {
    const last = groups.at(-1);
    if (last && last.group === option.group) last.options.push(option);
    else groups.push({ group: option.group, options: [option] });
  }
  return groups;
}
