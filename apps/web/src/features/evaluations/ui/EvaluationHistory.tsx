"use client";

import { useLocale, useTranslations } from "next-intl";

import type { EvaluationDetail } from "@/features/evaluations/view";
import { formatModelLabel } from "@/lib/ai/providers";

import { CompactScore } from "./ScoreSummary";

/** Every run of this evaluation: criteria version, model, engine and date. */
export function EvaluationHistory({ detail }: { detail: EvaluationDetail }) {
  const t = useTranslations("features.evaluationView");
  const locale = useLocale();
  if (detail.runs.length < 2) return null;
  const format = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
  return (
    <details className="text-xs">
      <summary className="cursor-pointer font-medium">
        {t("history", { count: detail.runs.length })}
      </summary>
      <ol className="mt-2 space-y-2">
        {detail.runs.map((run) => (
          <li key={run.id} className="space-y-0.5 [overflow-wrap:anywhere]">
            <p className="font-medium">
              <time dateTime={run.at}>{format.format(new Date(run.at))}</time>
              {run.current ? ` · ${t("currentRun")}` : ""}
            </p>
            <p className="text-muted-foreground">
              {run.version === null ? t("noCriteriaVersion") : t("criteriaVersion", { version: run.version })}
              {" · "}
              {run.source === "rules" ? `Harly Algorithm ${run.modelId}` : formatModelLabel(run.modelId)}
              {" · "}
              {t("engine", { engine: run.engineVersion })}
            </p>
            <CompactScore facts={run} />
          </li>
        ))}
      </ol>
    </details>
  );
}
