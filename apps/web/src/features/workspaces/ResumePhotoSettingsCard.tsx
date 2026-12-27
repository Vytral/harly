"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { toast } from "@/lib/notification-island/toast";
import { Card } from "@/components/ui/card";
import { ScanFaceIcon } from "lucide-react";
import { SettingRow } from "@/components/ui/setting-row";
import { Switch } from "@/components/ui/switch";
import { saveResumePhotoEnabledAction } from "@/features/workspaces/resume-photo-settings-actions";

/**
 * Workspace setting, on by default: use the portrait inside a candidate's own
 * resume as their avatar when they have no photo. The image is read on the
 * server and nothing is sent to a third party.
 */
export function ResumePhotoSettingsCard({
  enabled,
  available,
}: {
  enabled: boolean;
  /** False where this deployment cannot read photos out of resumes. */
  available: boolean;
}) {
  const t = useTranslations("features.workspaces.resumePhotoSettingsCard");
  const router = useRouter();
  const [pending, startToggle] = useTransition();
  const [optimistic, setOptimistic] = useState(enabled);

  function toggle(next: boolean) {
    setOptimistic(next);
    startToggle(async () => {
      try {
        const result = await saveResumePhotoEnabledAction(next);
        if (!result.ok) {
          setOptimistic(!next);
          toast.error(result.error ?? t("updateFailed"));
          return;
        }
        toast.success(next ? t("enabled") : t("disabled"));
        router.refresh();
      } catch {
        setOptimistic(!next);
        toast.error(t("updateFailed"));
      }
    });
  }

  return (
    <Card className="gap-0 p-0">
      <SettingRow
        icon={<ScanFaceIcon />}
        htmlFor="resume-photo-toggle"
        descriptionId="resume-photo-toggle-desc"
        align="start"
        title={t("title")}
        description={available ? t("description") : `${t("description")} ${t("unavailable")}`}
        control={
          <Switch
            id="resume-photo-toggle"
            aria-describedby="resume-photo-toggle-desc"
            checked={available && optimistic}
            onCheckedChange={toggle}
            disabled={!available || pending}
          />
        }
      />
    </Card>
  );
}
