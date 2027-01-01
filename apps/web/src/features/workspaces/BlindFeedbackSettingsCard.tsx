"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { toast } from "@/lib/notification-island/toast";
import { Card } from "@/components/ui/card";
import { EyeOffIcon } from "lucide-react";
import { SettingRow } from "@/components/ui/setting-row";
import { saveBlindFeedbackModeAction } from "@/features/workspaces/blind-feedback-settings-actions";
import { useSafeToggle } from "@/components/ui/use-safe-transition";
import type { BlindFeedbackMode } from "@/features/scorecards/blind-mode";

const MODES = ["off", "standard", "strict"] as const;

/** Workspace choice for blind feedback: who is blinded until they give their own. */
export function BlindFeedbackSettingsCard({ mode }: { mode: BlindFeedbackMode }) {
  const t = useTranslations("features.workspaces.blindFeedbackSettingsCard");
  const router = useRouter();
  const [pending, startSave] = useSafeToggle();
  const [optimistic, setOptimistic] = useState(mode);

  function choose(next: BlindFeedbackMode) {
    const previous = optimistic;
    setOptimistic(next);
    startSave(async () => {
      const result = await saveBlindFeedbackModeAction(next);
      if (!result.ok) {
        setOptimistic(previous);
        toast.error(result.error ?? t("updateFailed"));
        return;
      }
      toast.success(t("saved"));
      router.refresh();
    }, () => setOptimistic(previous));
  }

  return (
    <Card id="blind-feedback" className="gap-0 p-0">
      <SettingRow icon={<EyeOffIcon />} align="start" title={t("title")} description={t("description")} />
      <fieldset className="space-y-2 px-4 pb-4 sm:px-5">
        <legend className="sr-only">{t("title")}</legend>
        {MODES.map((value) => (
          <label
            key={value}
            className="flex cursor-pointer gap-3 rounded-[var(--radius-inner)] bg-card-inset p-3 has-focus-visible:ring-2 has-focus-visible:ring-near-ink"
          >
            <input
              type="radio"
              name="blind-feedback-mode"
              className="mt-1 accent-near-ink"
              checked={optimistic === value}
              disabled={pending}
              onChange={() => choose(value)}
            />
            <span className="min-w-0">
              <span className="block text-body font-medium text-near-ink">{t(`modes.${value}.title`)}</span>
              <span className="block text-small text-muted-foreground">{t(`modes.${value}.description`)}</span>
            </span>
          </label>
        ))}
      </fieldset>
    </Card>
  );
}
