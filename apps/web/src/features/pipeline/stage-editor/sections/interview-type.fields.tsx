"use client";

import { createContext, useContext } from "react";
import { useTranslations } from "next-intl";

import { Label } from "@/components/ui/label";

import { isOutcomeKind } from "../model";
import type { StageSection, StageSectionProps } from "./fields-types";
import { interviewTypeSetting } from "./interview-type";

export type InterviewTypeOption = { id: string; name: string };

/** The workspace's types, loaded once for all rows. Empty: nothing to choose. */
export const InterviewTypesContext = createContext<InterviewTypeOption[]>([]);

function InterviewTypeFields({ stage, busy, onSave }: StageSectionProps) {
  const t = useTranslations("features.scheduling.types");
  const types = useContext(InterviewTypesContext);
  if (types.length === 0) return null;
  const id = `stage-interview-type-${stage.id}`;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 pl-[4.5rem]">
      <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">
        {t("stageLabel")}
        <span className="sr-only"> ({stage.name})</span>
      </Label>
      <select
        id={id}
        value={stage.interviewTemplateId ?? ""}
        disabled={busy}
        onChange={(event) => onSave({ interviewTemplateId: event.target.value || null })}
        className="h-8 max-w-full min-w-0 rounded-[var(--radius-btn)] border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        <option value="">{t("followJob")}</option>
        {types.map((type) => (
          <option key={type.id} value={type.id}>{type.name}</option>
        ))}
      </select>
    </div>
  );
}

export const interviewTypeSection: StageSection = {
  id: interviewTypeSetting.id,
  order: interviewTypeSetting.order,
  region: "block",
  isVisible: (stage) => !isOutcomeKind(stage.kind),
  Component: InterviewTypeFields,
};
