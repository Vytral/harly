"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import { isOutcomeKind } from "../model";
import type { StageSection, StageSectionProps } from "./fields-types";
import { slaChange, slaSetting } from "./sla";

function SlaFields({ stage, busy, onSave }: StageSectionProps) {
  const t = useTranslations("features.pipeline.StageRow");
  const slaId = `stage-sla-${stage.id}`;
  const [draft, setDraft] = useState<{ value: string; base: number | null } | null>(null);
  const editing = draft !== null && draft.base === stage.slaDays;
  const shown = editing ? draft.value : (stage.slaDays?.toString() ?? "");

  function commit() {
    if (!editing || busy) return;
    const next = slaChange(draft.value, stage.slaDays);
    setDraft(null);
    if (next !== undefined) onSave({ slaDays: next });
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 pl-[4.5rem]">
      <Label htmlFor={slaId} className="text-xs font-normal text-muted-foreground">
        {t("slaLabel")}
      </Label>
      <Input
        id={slaId}
        type="number"
        inputMode="numeric"
        min={1}
        max={365}
        value={shown}
        disabled={busy}
        placeholder={t("slaPlaceholder")}
        onChange={(event) => setDraft({ value: event.target.value, base: stage.slaDays })}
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
      <span className="text-xs text-muted-foreground">{t("slaUnit")}</span>
      <p className="basis-full text-xs text-muted-foreground">{t("slaHelp")}</p>
    </div>
  );
}

export const slaSection: StageSection = {
  id: slaSetting.id,
  order: slaSetting.order,
  region: "block",
  isVisible: (stage) => !isOutcomeKind(stage.kind),
  Component: SlaFields,
};
