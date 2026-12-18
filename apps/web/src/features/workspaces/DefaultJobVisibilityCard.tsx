"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { EyeIcon } from "lucide-react";

import { Card } from "@/components/ui/card";
import { SettingRow } from "@/components/ui/setting-row";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/lib/notification-island/toast";
import { saveDefaultJobVisibilityAction } from "@/features/workspaces/job-visibility-settings-actions";

export function DefaultJobVisibilityCard({
  visibility,
}: {
  visibility: "public" | "internal";
}) {
  const t = useTranslations("features.workspaces.defaultJobVisibilityCard");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [internal, setInternal] = useState(visibility === "internal");

  function toggle(nextInternal: boolean) {
    setInternal(nextInternal);
    startTransition(async () => {
      try {
        const result = await saveDefaultJobVisibilityAction(
          nextInternal ? "internal" : "public",
        );
        if (!result.ok) {
          setInternal(!nextInternal);
          toast.error(result.error ?? t("updateFailed"));
          return;
        }
        toast.success(t("saved"));
        router.refresh();
      } catch {
        setInternal(!nextInternal);
        toast.error(t("updateFailed"));
      }
    });
  }

  return (
    <Card className="gap-0 p-0">
      <SettingRow
        icon={<EyeIcon />}
        htmlFor="default-job-visibility-toggle"
        descriptionId="default-job-visibility-toggle-desc"
        align="start"
        title={t("title")}
        description={internal ? t("internalDescription") : t("publicDescription")}
        control={
          <Switch
            id="default-job-visibility-toggle"
            aria-describedby="default-job-visibility-toggle-desc"
            checked={internal}
            onCheckedChange={toggle}
            disabled={pending}
          />
        }
      />
    </Card>
  );
}
