"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import type { StageSection, StageSectionProps } from "./fields-types";
import { publicNameChange, publicNameSetting } from "./public-name";

function PublicNameFields({ stage, busy, onSave }: StageSectionProps) {
  const t = useTranslations("features.pipeline.StageRow");
  const publicNameId = `stage-public-name-${stage.id}`;
  // A draft is shown only while the stored value is the one it started from.
  const [draft, setDraft] = useState<{ value: string; base: string | null } | null>(null);
  const editing = draft !== null && draft.base === stage.publicName;
  const shown = editing ? draft.value : (stage.publicName ?? "");

  function commit() {
    if (!editing || busy) return;
    const next = publicNameChange(draft.value, stage.publicName);
    setDraft(null);
    if (next !== undefined) onSave({ publicName: next });
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 pl-[4.5rem]">
      <Label htmlFor={publicNameId} className="text-xs font-normal text-muted-foreground">
        {t("publicNameLabel")}
      </Label>
      <Input
        id={publicNameId}
        value={shown}
        maxLength={120}
        disabled={busy}
        placeholder={stage.name}
        onChange={(event) => setDraft({ value: event.target.value, base: stage.publicName })}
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
        className="h-7 w-56 text-xs"
      />
      <p className="basis-full text-xs text-muted-foreground">{t("publicNameHelp")}</p>
    </div>
  );
}

export const publicNameSection: StageSection = {
  id: publicNameSetting.id,
  order: publicNameSetting.order,
  region: "block",
  Component: PublicNameFields,
};
