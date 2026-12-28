"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useSafeTransition } from "@/components/ui/use-safe-transition";
import { toast } from "@/lib/notification-island/toast";

import { saveCandidateFollowUpAction } from "./settings-actions";

/** Talent consent and the survey. Both off until somebody sets them. */
export function CandidateFollowUpCard({
  consentMonths,
  surveyEnabled,
  company,
}: {
  consentMonths: number | null;
  surveyEnabled: boolean;
  company: string;
}) {
  const t = useTranslations("features.talentConsent.settings");
  const tConsent = useTranslations("features.talentConsent");
  const router = useRouter();
  const [months, setMonths] = useState(consentMonths === null ? "" : String(consentMonths));
  const [survey, setSurvey] = useState(surveyEnabled);
  const [pending, startTransition] = useSafeTransition();
  const parsed = months.trim() === "" ? null : Number(months);
  const valid = parsed === null || (Number.isInteger(parsed) && parsed >= 1 && parsed <= 120);

  function save() {
    startTransition(async () => {
      const result = await saveCandidateFollowUpAction({ consentMonths: parsed, surveyEnabled: survey });
      if (!result.ok) {
        toast.error(t("failed"));
        return;
      }
      toast.success(t("saved"));
      router.refresh();
    });
  }

  return (
    <Card id="candidate-follow-up" className="gap-4 p-5">
      <h2 className="text-[15px] font-semibold">{t("title")}</h2>
      <div className="space-y-2">
        <Label htmlFor="consent-months">{t("monthsLabel")}</Label>
        <Input
          id="consent-months"
          type="number"
          min={1}
          max={120}
          inputMode="numeric"
          className="max-w-40"
          aria-describedby="consent-months-help"
          aria-invalid={!valid}
          value={months}
          onChange={(event) => setMonths(event.target.value)}
        />
        <p id="consent-months-help" className="text-sm text-soft-ink">{t("monthsHelp")}</p>
        {parsed !== null && valid ? (
          <p className="break-words rounded-[var(--radius-inner)] bg-card-inset p-3 text-sm">
            <span className="block text-soft-ink">{t("preview")}</span>
            {tConsent("consentText", { company, months: parsed })}
          </p>
        ) : null}
      </div>
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Label htmlFor="survey-enabled">{t("surveyLabel")}</Label>
          <p id="survey-enabled-help" className="text-sm text-soft-ink">{t("surveyHelp")}</p>
        </div>
        <Switch id="survey-enabled" aria-describedby="survey-enabled-help" checked={survey} onCheckedChange={setSurvey} />
      </div>
      <div>
        <Button type="button" onClick={save} disabled={pending || !valid}>
          {t("save")}
        </Button>
      </div>
    </Card>
  );
}
