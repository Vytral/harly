"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { CopyIcon, RssIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { SettingRow } from "@/components/ui/setting-row";
import { Switch } from "@/components/ui/switch";
import { useSafeToggle } from "@/components/ui/use-safe-transition";
import { toast } from "@/lib/notification-island/toast";

import { saveJobFeedEnabledAction } from "./actions";

export function JobFeedSettingsCard({ enabled, url }: { enabled: boolean; url: string }) {
  const t = useTranslations("features.jobFeed.settings");
  const router = useRouter();
  const [pending, startToggle] = useSafeToggle();
  const [optimistic, setOptimistic] = useState(enabled);

  function toggle(next: boolean) {
    setOptimistic(next);
    startToggle(async () => {
      const result = await saveJobFeedEnabledAction(next);
      if (!result.ok) {
        setOptimistic(!next);
        toast.error(t("updateFailed"));
        return;
      }
      toast.success(next ? t("enabled") : t("disabled"));
      router.refresh();
    }, () => setOptimistic(!next));
  }

  function copy() {
    navigator.clipboard.writeText(url).then(
      () => toast.success(t("copied")),
      () => toast.error(t("copyFailed")),
    );
  }

  return (
    <Card id="job-feed" className="gap-0 p-0">
      <SettingRow
        icon={<RssIcon />}
        htmlFor="job-feed-toggle"
        descriptionId="job-feed-toggle-desc"
        align="start"
        title={t("title")}
        description={t("description")}
        control={
          <Switch
            id="job-feed-toggle"
            aria-describedby="job-feed-toggle-desc"
            checked={optimistic}
            onCheckedChange={toggle}
            disabled={pending}
          />
        }
      />
      {enabled ? (
        <div className="flex flex-wrap gap-2 border-t border-hairline px-5 py-3">
          <Input readOnly value={url} aria-label={t("address")} className="min-w-0 flex-1 basis-56 font-mono text-xs" />
          <Button type="button" variant="outline" onClick={copy}>
            <CopyIcon className="size-4" />
            {t("copy")}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}
