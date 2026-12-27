"use client";

import { useTranslations } from "next-intl";

import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

import { emailSetting } from "./email";
import type { StageSection, StageSectionProps } from "./fields-types";

function EmailFields({ stage, busy, onSave }: StageSectionProps) {
  const t = useTranslations("features.pipeline.StageRow");
  const emailId = `stage-email-${stage.id}`;
  return (
    <div className="flex items-center gap-2" title={t("emailCandidatesHelp")}>
      <Switch
        id={emailId}
        checked={stage.emailConfig.candidateUpdatesEnabled}
        disabled={busy}
        onCheckedChange={(enabled) => onSave({ emailConfig: { candidateUpdatesEnabled: enabled } })}
        aria-label={t("emailToggleLabel", { name: stage.name })}
      />
      <Label htmlFor={emailId} className="text-xs font-normal text-muted-foreground">
        {t("emailCandidates")}
      </Label>
    </div>
  );
}

export const emailSection: StageSection = {
  id: emailSetting.id,
  order: emailSetting.order,
  region: "inline",
  Component: EmailFields,
};
