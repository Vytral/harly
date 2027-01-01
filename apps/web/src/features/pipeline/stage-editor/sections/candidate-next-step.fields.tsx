"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

import { isOutcomeKind } from "../model";
import { candidateNextStepChange, candidateNextStepSetting } from "./candidate-next-step";
import type { StageSection, StageSectionProps } from "./fields-types";

function CandidateNextStepFields({ stage, busy, onSave }: StageSectionProps) {
  const t = useTranslations("features.pipeline.CandidateStageFields");
  const id = `stage-candidate-next-${stage.id}`;
  const [draft, setDraft] = useState<{ value: string; base: string | null } | null>(null);
  const editing = draft !== null && draft.base === stage.candidateNextStep;
  const shown = editing ? draft.value : (stage.candidateNextStep ?? "");

  function commit() {
    if (!editing || busy) return;
    const next = candidateNextStepChange(draft.value, stage.candidateNextStep);
    setDraft(null);
    if (next !== undefined) onSave({ candidateNextStep: next });
  }

  return (
    <div className="mt-2 space-y-1 sm:pl-[4.5rem]">
      <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">
        {t("nextStepLabel")}
      </Label>
      <Textarea
        id={id}
        rows={2}
        maxLength={500}
        value={shown}
        disabled={busy}
        aria-describedby={`${id}-help`}
        onChange={(event) => setDraft({ value: event.target.value, base: stage.candidateNextStep })}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Escape" && editing) {
            event.preventDefault();
            setDraft(null);
          }
        }}
        className="min-h-14 text-xs"
      />
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        {t("nextStepHelp")}
      </p>
    </div>
  );
}

export const candidateNextStepSection: StageSection = {
  id: candidateNextStepSetting.id,
  order: candidateNextStepSetting.order,
  region: "block",
  isVisible: (stage) => !isOutcomeKind(stage.kind),
  Component: CandidateNextStepFields,
};
