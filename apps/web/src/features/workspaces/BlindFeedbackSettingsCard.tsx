"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { toast } from "@/lib/notification-island/toast";
import { Card } from "@/components/ui/card";
import { EyeOffIcon } from "lucide-react";
import { SettingRow } from "@/components/ui/setting-row";
import { Switch } from "@/components/ui/switch";
import { saveBlindFeedbackEnabledAction } from "@/features/workspaces/blind-feedback-settings-actions";
import { useSafeToggle } from "@/components/ui/use-safe-transition";

/** Workspace switch for blind feedback: others' scorecards stay hidden until you submit yours. */
export function BlindFeedbackSettingsCard({ enabled }: { enabled: boolean }) {
  const t = useTranslations("features.workspaces.blindFeedbackSettingsCard");
  const router = useRouter();
  const [pending, startToggle] = useSafeToggle();
  const [optimistic, setOptimistic] = useState(enabled);

  function toggle(next: boolean) {
    setOptimistic(next);
    startToggle(async () => {
      const result = await saveBlindFeedbackEnabledAction(next);
      if (!result.ok) {
        setOptimistic(!next);
        toast.error(result.error ?? t("updateFailed"));
        return;
      }
      toast.success(next ? t("enabled") : t("disabled"));
      router.refresh();
    }, () => setOptimistic(!next));
  }

  return (
    <Card id="blind-feedback" className="gap-0 p-0">
      <SettingRow
        icon={<EyeOffIcon />}
        htmlFor="blind-feedback-toggle"
        descriptionId="blind-feedback-toggle-desc"
        align="start"
        title={t("title")}
        description={t("description")}
        control={
          <Switch
            id="blind-feedback-toggle"
            aria-describedby="blind-feedback-toggle-desc"
            checked={optimistic}
            onCheckedChange={toggle}
            disabled={pending}
          />
        }
      />
    </Card>
  );
}
