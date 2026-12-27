"use client";

import { useState, useTransition } from "react";
import { useFormatter, useTranslations } from "next-intl";

import { stageLabel } from "@/features/pipeline/stage-label";

import { previewTimeTriggerAction } from "../../actions";
import type { WorkflowNode } from "../../definition/schema-v2";
import { patchTriggerFilter } from "../../schema";
import {
  formatThreshold,
  MAX_COOLDOWN_DAYS,
  MAX_THRESHOLD_DAYS,
  parseRunAgain,
  parseThreshold,
  RUN_AGAIN_KEY,
  STAGE_LIMIT,
  THRESHOLD_KEY,
  type TimeUnit,
  type TriggerSchedule,
} from "../../time/config";
import type { TimePreview } from "../../time/preview";
import { builderFieldClass } from "../field-styles";
import { camelCase } from "../catalog";
import { BuilderSelect } from "./BuilderSelect";
import type { InspectorBuilderData } from "./NodeInspector";

type TriggerNode = Extract<WorkflowNode, { type: "trigger" }>;
type Change = (node: WorkflowNode) => void;

const STAGE_KINDS = ["applied", "screening", "interview", "offer", "custom"] as const;
const inputClass = builderFieldClass();
const labelClass = "mb-1 block text-xs font-medium text-foreground";
const helpClass = "mt-1 text-[11px] leading-4 text-soft-ink";

/** "How long", in words, and for stays in a stage, which stage. */
export function TimeTriggerFields({
  node,
  schedule,
  builderData,
  onChangeNode,
}: {
  node: TriggerNode;
  schedule: TriggerSchedule;
  builderData: InspectorBuilderData;
  onChangeNode: Change;
}) {
  const t = useTranslations("features.automations.timeTrigger");
  const tStages = useTranslations("labels.pipeline.stages");
  const tKinds = useTranslations("features.automations.ConditionPanel.stageKinds");
  const threshold = parseThreshold(node.filter?.[THRESHOLD_KEY], schedule);
  const after = threshold?.kind === "after" ? threshold : null;
  const fallback = parseThreshold(schedule.defaultThreshold, schedule) as { amount: number; unit: TimeUnit };
  const unit = after?.unit ?? fallback.unit;
  const jobId = typeof node.filter?.jobId === "string" ? node.filter.jobId : "";
  const stages = (builderData.stages ?? []).filter((stage) => stage.jobId === jobId);
  const set = (patch: Record<string, string>) =>
    onChangeNode({ ...node, filter: patchTriggerFilter(node.filter, patch) });
  const max = MAX_THRESHOLD_DAYS * (unit === "hours" ? 24 : 1);

  return (
    <div className="space-y-3">
      <fieldset>
        <legend className={labelClass}>{t(`question.${camelCase(node.event)}`)}</legend>
        {schedule.stage ? (
          <BuilderSelect
            aria-label={t("measure")}
            value={threshold?.kind === "stageLimit" ? STAGE_LIMIT : "amount"}
            onChange={(event) =>
              set({ [THRESHOLD_KEY]: event.target.value === STAGE_LIMIT ? STAGE_LIMIT : schedule.defaultThreshold })
            }
            className={`${inputClass} mb-2`}
          >
            <option value="amount">{t("fixedTime")}</option>
            <option value={STAGE_LIMIT}>{t("stageLimit")}</option>
          </BuilderSelect>
        ) : null}
        {threshold?.kind === "stageLimit" ? (
          <p className={helpClass}>{t("stageLimitHelp")}</p>
        ) : (
          <div className="flex gap-2">
            <input
              type="number"
              inputMode="numeric"
              min={schedule.allowZero ? 0 : 1}
              max={max}
              aria-label={t("amount")}
              aria-invalid={!after}
              value={after?.amount ?? ""}
              onChange={(event) => {
                const amount = Math.min(max, Math.trunc(Number(event.target.value)));
                set({
                  [THRESHOLD_KEY]:
                    event.target.value === "" || amount < 0 ? "" : formatThreshold(amount, unit),
                });
              }}
              className={builderFieldClass({ className: "w-24 shrink-0" })}
            />
            <BuilderSelect
              aria-label={t("unit")}
              value={unit}
              onChange={(event) =>
                set({ [THRESHOLD_KEY]: formatThreshold(after?.amount ?? fallback.amount, event.target.value as TimeUnit) })
              }
              className={inputClass}
            >
              {schedule.units.map((option) => (
                <option key={option} value={option}>
                  {t(`units.${option}.${schedule.direction}`)}
                </option>
              ))}
            </BuilderSelect>
          </div>
        )}
        <p className={helpClass}>{t("startsNow")}</p>
      </fieldset>

      {schedule.stage ? (
        <label className="block">
          <span className={labelClass}>{t("stage")}</span>
          <BuilderSelect
            value={String(node.filter?.[jobId ? "stageId" : "stageKind"] ?? "")}
            onChange={(event) =>
              set(jobId ? { stageId: event.target.value, stageKind: "" } : { stageKind: event.target.value, stageId: "" })
            }
            className={inputClass}
          >
            <option value="">{t("anyStage")}</option>
            {jobId
              ? stages.map((stage) => (
                  <option key={stage.id} value={stage.id}>
                    {stageLabel(stage.name, tStages)}
                  </option>
                ))
              : STAGE_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {tKinds(kind)}
                  </option>
                ))}
          </BuilderSelect>
        </label>
      ) : null}
    </div>
  );
}

export function RunAgainField({ node, onChangeNode }: { node: TriggerNode; onChangeNode: Change }) {
  const t = useTranslations("features.automations.timeTrigger.runAgain");
  const policy = parseRunAgain(node.filter?.[RUN_AGAIN_KEY]);
  const set = (value: string) =>
    onChangeNode({ ...node, filter: patchTriggerFilter(node.filter, { [RUN_AGAIN_KEY]: value }) });
  return (
    <div>
      <label className="block">
        <span className={labelClass}>{t("label")}</span>
        <BuilderSelect
          value={policy?.mode ?? ""}
          onChange={(event) => set(event.target.value === "cooldown" ? "7d" : event.target.value)}
          className={inputClass}
        >
          <option value="">{t("always")}</option>
          <option value="once">{t("once")}</option>
          <option value="stage">{t("stage")}</option>
          <option value="cooldown">{t("cooldown")}</option>
        </BuilderSelect>
      </label>
      {policy?.mode === "cooldown" ? (
        <label className="mt-2 flex items-center gap-2 text-xs text-foreground">
          {t("days")}
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_COOLDOWN_DAYS}
            value={policy.days}
            onChange={(event) => {
              const days = Math.min(MAX_COOLDOWN_DAYS, Math.trunc(Number(event.target.value)));
              if (days >= 1) set(`${days}d`);
            }}
            className={builderFieldClass({ className: "w-24" })}
          />
        </label>
      ) : null}
    </div>
  );
}

/** Counts what the trigger would look at. It never runs anything. */
export function TimePreviewPanel({ node }: { node: TriggerNode }) {
  const t = useTranslations("features.automations.timeTrigger.preview");
  const format = useFormatter();
  const key = JSON.stringify([node.event, node.filter]);
  const [result, setResult] = useState<{ key: string; preview: TimePreview | null; error?: string } | null>(null);
  const [pending, start] = useTransition();
  // A count for other settings would mislead.
  const current = result?.key === key ? result : null;

  return (
    <div className="space-y-2 rounded-xl border border-border bg-pure-snow p-3">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const response = await previewTimeTriggerAction({ event: node.event, filter: node.filter });
            setResult({
              key,
              preview: response.ok ? (response.preview ?? null) : null,
              error: response.ok ? undefined : response.error,
            });
          })
        }
        className="min-h-9 text-xs font-medium text-foreground underline underline-offset-2 disabled:opacity-60"
      >
        {pending ? t("checking") : t("check")}
      </button>
      <div aria-live="polite" className="space-y-1 text-[11px] leading-4 text-soft-ink">
        {current?.error ? <p className="text-danger-rust">{current.error}</p> : null}
        {current && !current.error && !current.preview ? <p>{t("unavailable")}</p> : null}
        {current?.preview ? (
          <>
            <p className="text-foreground">{t("passed", { count: current.preview.passed })}</p>
            <p className="text-foreground">{t("upcoming", { count: current.preview.upcoming })}</p>
            <ul className="space-y-1">
              {current.preview.next.map((row, index) => (
                <li key={index} className="break-words">
                  {t("row", {
                    candidate: row.candidateName,
                    job: row.jobTitle,
                    when: format.dateTime(new Date(row.dueAt), { dateStyle: "medium", timeStyle: "short" }),
                  })}
                </li>
              ))}
            </ul>
            <p>{t("nothingRan")}</p>
          </>
        ) : null}
      </div>
    </div>
  );
}
