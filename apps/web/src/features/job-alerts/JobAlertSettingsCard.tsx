"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { BellRingIcon } from "lucide-react";

import { Card } from "@/components/ui/card";
import { SettingRow } from "@/components/ui/setting-row";
import { Switch } from "@/components/ui/switch";
import { useSafeToggle } from "@/components/ui/use-safe-transition";
import { toast } from "@/lib/notification-island/toast";

import { saveJobAlertsEnabledAction } from "./actions";

export function JobAlertSettingsCard({
  enabled,
  subscribers,
  canEmail,
}: {
  enabled: boolean;
  subscribers: number;
  canEmail: boolean;
}) {
  const t = useTranslations("features.jobAlerts.settings");
  const router = useRouter();
  const [pending, startToggle] = useSafeToggle();
  const [optimistic, setOptimistic] = useState(enabled);

  function toggle(next: boolean) {
    setOptimistic(next);
    startToggle(async () => {
      const result = await saveJobAlertsEnabledAction(next);
      if (!result.ok) {
        setOptimistic(!next);
        toast.error(t("updateFailed"));
        return;
      }
      toast.success(next ? t("enabled") : t("disabled"));
      router.refresh();
    }, () => setOptimistic(!next));
  }

  return (
    <Card id="job-alerts" className="gap-0 p-0">
      <SettingRow
        icon={<BellRingIcon />}
        htmlFor="job-alerts-toggle"
        descriptionId="job-alerts-toggle-desc"
        align="start"
        title={t("title")}
        description={
          <>
            {t("description")} {t("subscribers", { count: subscribers })}
            {canEmail ? null : <span className="mt-1 block font-medium">{t("needsEmail")}</span>}
          </>
        }
        control={
          <Switch
            id="job-alerts-toggle"
            aria-describedby="job-alerts-toggle-desc"
            checked={optimistic}
            onCheckedChange={toggle}
            disabled={pending}
          />
        }
      />
    </Card>
  );
}
