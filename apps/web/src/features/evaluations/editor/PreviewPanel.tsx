"use client";

import { useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { LoadingState } from "@/components/ui/loading-state";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SidePanel } from "@/components/ui/side-panel";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { Textarea } from "@/components/ui/textarea";

import type { PreviewResult, PreviewVerdict } from "./data";
import { criterionName } from "../default-names";
import { previewCriteriaAction } from "./actions";
import { usePreviewApplications } from "./TargetPicker";

// Mirrors the server's limits, which enforce them.
const RULES_LIMIT = 10;
const AI_LIMIT = 5;

const TONES: Record<PreviewVerdict["status"], StatusPillTone> = {
  met: "success",
  partial: "warning",
  not_met: "danger",
  insufficient_evidence: "neutral",
  not_applicable: "neutral",
};

type Row = {
  id: string;
  name: string;
  current: { score: number | null; coverage: number | null; version: number | null } | null;
  result?: PreviewResult;
  error?: string;
};

export function PreviewPanel({
  jobId,
  canReadApplications,
  aiConfigured,
  onClose,
}: {
  jobId: string;
  canReadApplications: boolean;
  aiConfigured: boolean;
  onClose: () => void;
}) {
  const t = useTranslations("features.criteriaEditor.preview");
  const tLoading = useTranslations("features.criteriaEditor");
  const applications = usePreviewApplications(jobId, canReadApplications);
  const [engine, setEngine] = useState<"rules" | "ai">("rules");
  const [source, setSource] = useState<"past" | "sample">(canReadApplications ? "past" : "sample");
  const [picked, setPicked] = useState<string[] | null>(null);
  const [sample, setSample] = useState(() => t("sampleDefault"));
  const [rows, setRows] = useState<Row[]>([]);
  const [running, setRunning] = useState(false);
  const stopped = useRef(false);
  const sampleId = useId();

  const limit = engine === "ai" ? AI_LIMIT : RULES_LIMIT;
  const selected = (picked ?? (applications ?? []).slice(0, AI_LIMIT).map((a) => a.applicationId)).slice(0, limit);
  const ready = source === "sample" ? sample.trim().length > 0 : selected.length > 0;

  async function run() {
    stopped.current = false;
    setRunning(true);
    const queue: Array<Row & { target: unknown }> =
      source === "sample"
        ? [{ id: "sample", name: t("sample"), current: null, target: { sampleText: sample } }]
        : (applications ?? [])
            .filter((a) => selected.includes(a.applicationId))
            .map((a) => ({
              id: a.applicationId,
              name: a.name,
              current: { score: a.score, coverage: a.coverage, version: a.version },
              target: { applicationId: a.applicationId },
            }));
    setRows(queue);
    // One at a time: results show as they arrive and a closed panel stops the rest.
    for (const { target, ...row } of queue) {
      if (stopped.current) break;
      let done: Partial<Row>;
      try {
        const response = await previewCriteriaAction({ jobId, target, engine });
        done = response.success ? { result: response.data } : { error: response.error };
      } catch {
        done = { error: t("failed") };
      }
      setRows((current) => current.map((item) => (item.id === row.id ? { ...item, ...done } : item)));
      if (done.error) break;
    }
    setRunning(false);
  }

  const finished = rows.filter((row) => row.result || row.error).length;

  return (
    <SidePanel
      open
      size="lg"
      title={t("title")}
      description={t("description")}
      onOpenChange={(open) => {
        if (open) return;
        stopped.current = true;
        onClose();
      }}
      footer={
        <Button type="button" onClick={run} disabled={running || !ready}>
          {running ? t("running", { done: finished, total: rows.length }) : engine === "ai" ? t("runAi") : t("runRules")}
        </Button>
      }
    >
      <div className="space-y-4">
        <SegmentedControl
          aria-label={t("engine")}
          value={engine}
          onValueChange={setEngine}
          options={[
            { value: "rules", label: t("rules") },
            { value: "ai", label: t("ai"), disabled: !aiConfigured },
          ]}
        />
        {!aiConfigured ? <p className="text-[12.5px] text-soft-ink">{t("aiOff")}</p> : null}
        {engine === "ai" ? (
          <Callout tone="info">{t("aiCost", { calls: (source === "sample" ? 1 : selected.length) * 2, limit: AI_LIMIT })}</Callout>
        ) : null}

        {canReadApplications ? (
          <SegmentedControl
            aria-label={t("source")}
            value={source}
            onValueChange={setSource}
            options={[
              { value: "past", label: t("past") },
              { value: "sample", label: t("sample") },
            ]}
          />
        ) : null}

        {source === "sample" ? (
          <div className="space-y-1.5">
            <label htmlFor={sampleId} className="text-[13px] font-medium text-near-ink">{t("sampleLabel")}</label>
            <Textarea id={sampleId} rows={8} value={sample} maxLength={12000} onChange={(event) => setSample(event.target.value)} />
          </div>
        ) : applications === null ? (
          <LoadingState shape="rows" count={3} label={tLoading("loading")} />
        ) : applications.length === 0 ? (
          <p className="text-[13.5px] text-soft-ink">{t("noApplications")}</p>
        ) : (
          <fieldset className="space-y-1">
            <legend className="mb-1 text-[13px] font-medium text-near-ink">{t("choose", { limit })}</legend>
            {applications.map((application) => {
              const checked = selected.includes(application.applicationId);
              return (
                <label key={application.applicationId} className="flex items-start gap-2.5 rounded-md px-1 py-1.5 text-[13.5px] text-near-ink hover:bg-row-wash">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 shrink-0 accent-[var(--near-ink)]"
                    checked={checked}
                    disabled={running || (!checked && selected.length >= limit)}
                    onChange={() =>
                      setPicked(
                        checked
                          ? selected.filter((id) => id !== application.applicationId)
                          : [...selected, application.applicationId],
                      )
                    }
                  />
                  <span className="min-w-0 break-words">
                    {application.name}
                    <span className="block text-[12px] text-soft-ink">
                      {[t(`status.${application.status}`), application.stage].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>
        )}

        <div aria-live="polite" className="space-y-3">
          {rows.map((row) => (
            <Result key={row.id} row={row} waiting={running} />
          ))}
          {rows.length > 0 ? <p className="text-[12.5px] text-soft-ink">{t("nothingStored")}</p> : null}
        </div>
      </div>
    </SidePanel>
  );
}

function Result({ row, waiting }: { row: Row; waiting: boolean }) {
  const t = useTranslations("features.criteriaEditor.preview");
  const tSupport = useTranslations("features.evaluationSupport");
  const tEditor = useTranslations("features.criteriaEditor");
  const tName = useTranslations("features.criteriaEditor.defaultNames");
  const { result } = row;
  const score = (value: number | null) => (value === null ? t("noScore") : t("scoreOf", { score: value }));
  const coverage = (value: number) => t("coverageOf", { coverage: value });

  return (
    <section className="space-y-2 rounded-[var(--radius-inner)] border border-hairline p-3" aria-label={row.name}>
      <h3 className="break-words text-[14px] font-semibold text-near-ink">{row.name}</h3>
      {row.error ? <p role="alert" className="text-[13px] text-danger-rust">{row.error}</p> : null}
      {!result && !row.error ? <p className="text-[13px] text-soft-ink">{waiting ? t("waiting") : t("notRun")}</p> : null}
      {result ? (
        <>
          {result.aiFellBack ? <Callout tone="warning">{result.aiLimitReached ? t("limitReached") : t("fellBack")}</Callout> : null}
          <dl className="grid gap-2 sm:grid-cols-2">
            <div className="rounded-[var(--radius-inner)] bg-card-inset p-2.5">
              <dt className="text-[12px] font-medium text-soft-ink">{t("score")}</dt>
              <dd className="text-[15px] font-semibold tabular-nums text-near-ink">{score(result.score)}</dd>
              {row.current && (row.current.score !== null || row.current.version !== null) ? (
                <dd className="text-[12px] text-soft-ink">
                  {row.current.version === null ? t("storedPlain", { score: score(row.current.score) }) : t("stored", { score: score(row.current.score), version: row.current.version })}
                </dd>
              ) : null}
            </div>
            <div className="rounded-[var(--radius-inner)] bg-card-inset p-2.5">
              <dt className="text-[12px] font-medium text-soft-ink">{t("coverage")}</dt>
              <dd className="text-[15px] font-semibold tabular-nums text-near-ink">{coverage(result.coverage)}</dd>
              {row.current?.coverage != null ? (
                <dd className="text-[12px] text-soft-ink">{t("storedPlain", { score: coverage(row.current.coverage) })}</dd>
              ) : null}
            </div>
          </dl>
          <p className="text-[13px] text-near-ink">{t(`recommendations.${result.recommendation}`)}</p>
          <details>
            <summary className="cursor-pointer rounded text-[13px] font-medium text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink">
              {t("verdictList", { count: result.verdicts.length })}
            </summary>
            <ul className="mt-2 space-y-2">
              {result.verdicts.map((verdict) => (
                <li key={verdict.key} className="space-y-1 rounded-[var(--radius-inner)] bg-card-inset p-2.5 text-[13px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 break-words font-medium text-near-ink">{criterionName(verdict, tName)}</span>
                    <StatusPill size="sm" tone={TONES[verdict.status]}>{tEditor(`verdicts.${verdict.status}`)}</StatusPill>
                  </div>
                  {verdict.quote ? (
                    <blockquote className="break-words border-l-2 border-hairline pl-2 text-soft-ink">
                      “{verdict.quote}”
                      {verdict.source ? <span className="block text-[12px]">{t(`sources.${verdict.source}`)}</span> : null}
                    </blockquote>
                  ) : null}
                  {verdict.discarded ? (
                    <p className="break-words text-warning-clay">
                      {verdict.discarded.quote ? <span className="block">{tSupport("notCounted", { quote: verdict.discarded.quote })}</span> : null}
                      {verdict.discarded.reason === "not_in_material"
                        ? t("notInMaterial")
                        : tSupport(`reasons.${verdict.discarded.reason}`)}
                    </p>
                  ) : verdict.missing && !verdict.quote ? (
                    <p className="break-words text-soft-ink">{verdict.missing}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          </details>
        </>
      ) : null}
    </section>
  );
}
