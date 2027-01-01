"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import { isOutcomeKind } from "../model";
import { CandidatePreview } from "./candidate-preview";
import { candidateResponseDaysSetting } from "./candidate-response-days";
import type { StageSection, StageSectionProps } from "./fields-types";
import { slaChange } from "./sla";

function CandidateResponseDaysFields({ stage, busy, onSave }: StageSectionProps) {
  const t = useTranslations("features.pipeline.CandidateStageFields");
  const id = `stage-candidate-days-${stage.id}`;
  const [draft, setDraft] = useState<{ value: string; base: number | null } | null>(null);
  const editing = draft !== null && draft.base === stage.candidateResponseDays;
  const shown = editing ? draft.value : (stage.candidateResponseDays?.toString() ?? "");

  function commit() {
    if (!editing || busy) return;
    // Same bounds as the time limit: whole days from 1 to 365, empty clears.
    const next = slaChange(draft.value, stage.candidateResponseDays);
    setDraft(null);
    if (next !== undefined) onSave({ candidateResponseDays: next });
  }

  return (
    <div className="mt-2 space-y-2 sm:pl-[4.5rem]">
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">
          {t("daysLabel")}
        </Label>
        <Input
          id={id}
          type="number"
          inputMode="numeric"
          min={1}
          max={365}
          value={shown}
          disabled={busy}
          aria-describedby={`${id}-help`}
          onChange={(event) => setDraft({ value: event.target.value, base: stage.candidateResponseDays })}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            } else if (event.key === "Escape" && editing) {
              event.preventDefault();
              setDraft(null);
            }
          }}
          className="h-7 w-24 text-xs"
        />
        <span className="text-xs text-muted-foreground">{t("daysUnit")}</span>
        {stage.slaDays !== null && stage.slaDays !== stage.candidateResponseDays ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 text-xs"
            disabled={busy}
            onClick={() => {
              setDraft(null);
              onSave({ candidateResponseDays: stage.slaDays });
            }}
          >
            {t("useTimeLimit", { days: stage.slaDays })}
          </Button>
        ) : null}
      </div>
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        {t("daysHelp")}
      </p>
      <CandidatePreview nextStep={stage.candidateNextStep} days={stage.candidateResponseDays} />
    </div>
  );
}

export const candidateResponseDaysSection: StageSection = {
  id: candidateResponseDaysSetting.id,
  order: candidateResponseDaysSetting.order,
  region: "block",
  isVisible: (stage) => !isOutcomeKind(stage.kind),
  Component: CandidateResponseDaysFields,
};
