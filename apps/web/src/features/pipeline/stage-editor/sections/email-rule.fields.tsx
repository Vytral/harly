"use client";

import { useTranslations } from "next-intl";

import { isTerminalStageKind } from "@harly/db/stage-kind";

import { Label } from "@/components/ui/label";
import { ruleInForce } from "@/features/comms/email-rules-shared";
import { neverSendsAbove } from "@/features/comms/policy";
import {
  NeverAboveNote,
  StageEmailRuleSelect,
  useStageEmailRules,
} from "@/features/comms/StageEmailRules";

import { emailRuleSetting } from "./email-rule";
import type { StageSection, StageSectionProps } from "./fields-types";

function EmailRuleFields({ stage, busy, onSave }: StageSectionProps) {
  const t = useTranslations("features.comms.stageRule");
  const rules = useTranslations("features.comms.rules");
  const inherited = useStageEmailRules();
  if (!inherited) return null;

  const id = `stage-email-rule-${stage.id}`;
  const enabled = stage.emailConfig.candidateUpdatesEnabled;
  const { mode, source } = ruleInForce({ ...inherited, stage: stage.emailMode });
  const above = neverSendsAbove("stage", inherited);

  return (
    <div className="mt-2 space-y-1 pl-[4.5rem]">
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">
          {t("stageLabel")}
          <span className="sr-only"> ({stage.name})</span>
        </Label>
        <StageEmailRuleSelect
          id={id}
          value={stage.emailMode}
          inherited={rules(ruleInForce(inherited).mode)}
          inheritLabel="inheritJob"
          above={above}
          disabled={busy}
          describedBy={`${id}-effective`}
          onChange={(to) => onSave({ emailMode: { from: stage.emailMode, to } })}
        />
      </div>
      <p id={`${id}-effective`} className="text-xs text-muted-foreground">
        {enabled ? t("inForce", { rule: rules(mode), source: t(`source.${source}`) }) : t("switchedOff")}
        {enabled && stage.kind === "offer" && mode !== "never" ? ` ${t("offerNote")}` : ""}
      </p>
      <NeverAboveNote
        above={above}
        value={stage.emailMode}
        canChangeWorkspace={inherited.canChangeWorkspace}
      />
    </div>
  );
}

export const emailRuleSection: StageSection = {
  id: emailRuleSetting.id,
  order: emailRuleSetting.order,
  region: "block",
  // Hiring, rejecting and withdrawing are decisions: no stage update goes with them.
  isVisible: (stage) => !isTerminalStageKind(stage.kind),
  Component: EmailRuleFields,
};
