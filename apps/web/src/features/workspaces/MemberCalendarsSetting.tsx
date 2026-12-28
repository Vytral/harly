"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { SettingRow } from "@/components/ui/setting-row";
import { Switch } from "@/components/ui/switch";
import { useSafeToggle } from "@/components/ui/use-safe-transition";
import { setReadMemberCalendarsAction } from "@/features/workspaces/member-calendar-actions";
import { toast } from "@/lib/notification-island/toast";

/** The switch for reading interviewers' calendars; an invitation until somebody chooses. */
export function MemberCalendarsSetting({
  value,
  provider,
  canEdit,
}: {
  value: boolean | null;
  provider: "gcal" | "outlook";
  canEdit: boolean;
}) {
  const t = useTranslations("features.workspaces.memberCalendars");
  const router = useRouter();
  const [pending, start] = useSafeToggle();

  function set(read: boolean) {
    start(async () => {
      const result = await setReadMemberCalendarsAction({ read, from: provider });
      if (!result.ok) {
        toast.error(t("failed"));
        return;
      }
      toast.success(read ? t("turnedOn") : t("turnedOff"));
      router.refresh();
    });
  }

  const description = `${t("what")} ${t(`who.${provider}`)} ${t("onConnect")}`;
  if (value === null) {
    return (
      <Callout tone="info">
        <p className="font-medium">{t("title")}</p>
        <p>{description}</p>
        {canEdit ? (
          <Button type="button" variant="outline" size="sm" className="mt-2" disabled={pending} onClick={() => set(true)}>
            {t("turnOn")}
          </Button>
        ) : null}
      </Callout>
    );
  }
  return (
    <SettingRow
      htmlFor={`member-calendars-${provider}`}
      className="rounded-[var(--radius-inner)] border border-hairline px-4 py-3"
      title={t("title")}
      description={description}
      control={
        <Switch
          id={`member-calendars-${provider}`}
          checked={value}
          disabled={!canEdit || pending}
          onCheckedChange={set}
        />
      }
    />
  );
}
