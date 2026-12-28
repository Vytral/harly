"use client";

import { IntegrationHealthNotice } from "@/features/integrations/health/ui/IntegrationHealthNotice";
import type { IntegrationHealthView } from "@/features/integrations/health/model";
import { providerStatusLabel, providerStatusTone } from "@/features/integrations/health/connection-label";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "@/lib/notification-island/toast";

import {
  disconnectGCalAction,
  listGCalCalendarsAction,
  saveGCalSettingsAction,
  testGCalConnectionAction,
  type GCalCalendar,
} from "@/features/workspaces/gcal-settings-actions";
import type { WorkspaceGCalStatus } from "@/lib/gcal/config";
import {
  IntegrationHeader,
  InlineReveal,
  IntegrationSetupGuide,
} from "@/features/workspaces/IntegrationDetailShell";
import { StatCell } from "@/features/workspaces/settings-ui";
import { GoogleCalendarLogo } from "@/components/ui/icons/brands";
import {
  BadgeCheckIcon,
  LoaderCircleIcon,
  SettingsIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Callout } from "@/components/ui/callout";
import { MemberCalendarsSetting } from "@/features/workspaces/MemberCalendarsSetting";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SaveError } from "@/components/ui/save-error";
import { useDirtyValues, useSafeRequest, useSafeTransition } from "@/components/ui/use-safe-transition";

export function GCalConnectPanel({
  status,
  canEdit,
  workspaceId,
  tileSurface,
  description,
  health,
  outlookWrites,
  readMembers,
}: {
  health?: IntegrationHealthView;
  /** Interview events go to Outlook, chosen there. */
  outlookWrites: boolean;
  /** Null while nobody has chosen whether to read interviewers' calendars. */
  readMembers: boolean | null;
  status: WorkspaceGCalStatus;
  canEdit: boolean;
  workspaceId: string;
  tileSurface?: "light" | "dark";
  description: string;
}) {
  const t = useTranslations("features.workspaces.gcalConnectPanel");
  const router = useRouter();
  const isConnected = status.hasRefreshToken;
  const [open, setOpen] = useState(isConnected);
  const [disconnecting, startDisconnect] = useSafeRequest();
  const [testing, startTest] = useSafeRequest();

  const statusTone = providerStatusTone(health, isConnected ? (status.enabled ? "success" : "neutral") : "neutral");
  const statusLabel = providerStatusLabel(health, isConnected
    ? status.enabled
      ? t("connected")
      : t("disabled")
    : t("notConnected"));

  const installUrl = `/api/integrations/google/install?ws=${workspaceId}`;

  function disconnect() {
    startDisconnect(async () => {
      const result = await disconnectGCalAction();
      if (!result.ok) {
        toast.error(result.error ?? t("disconnectFailed"));
        return;
      }
      toast.success(t("disconnected"));
      router.refresh();
    });
  }

  function testConnection() {
    startTest(async () => {
      const result = await testGCalConnectionAction();
      if (result.ok) {
        toast.success(t("connectionWorking"));
      } else {
        toast.error(result.error ?? t("testFailed"));
        // An invalid_grant clears the stored token server-side. Refresh here so
        // the panel immediately changes from the stale connected state to the
        // actionable Connect Google state.
        router.refresh();
      }
    });
  }

  return (
    <div className="space-y-6">
      <IntegrationHeader
        logo={GoogleCalendarLogo}
        tileSurface={tileSurface}
        name="Google Calendar"
        description={description}
        statusLabel={statusLabel}
        statusTone={statusTone}
        action={
          canEdit ? (
            isConnected ? (
              <Button
                variant="outline"
                onClick={() => setOpen((v) => !v)}
                aria-expanded={open}
              >
                <SettingsIcon className="size-4" />
                {open ? t("hideSettings") : t("manage")}
              </Button>
            ) : status.hasCredentials ? (
              <Button asChild>
                <a href={installUrl}>
                  <GoogleCalendarLogo className="size-4" />
                  {t("connectGoogle")}
                </a>
              </Button>
            ) : null
          ) : null
        }
      />
      {health ? <IntegrationHealthNotice health={health} reconnectHref={installUrl} /> : null}

      {!status.hasCredentials && !isConnected ? (
        <IntegrationSetupGuide envVars={["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]} />
      ) : null}

      {isConnected ? (
        <Card className="overflow-hidden p-0">
          <div className="grid grid-cols-1 divide-y sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            <StatCell label={t("account")}>
              <GoogleCalendarLogo className="size-4" />
              {status.accountEmail ?? t("notConnected")}
            </StatCell>
            <StatCell label={t("calendar")}>
              {status.calendarId === "primary"
                ? t("primaryCalendar")
                : status.calendarId ?? t("notSelected")}
            </StatCell>
            <StatCell label={t("status")}>
              <button
                type="button"
                onClick={testConnection}
                disabled={testing}
                className="flex items-center gap-1.5 text-sm font-medium text-near-ink hover:underline disabled:opacity-50"
              >
                {testing ? (
                  <LoaderCircleIcon className="size-3.5 animate-spin" />
                ) : (
                  <BadgeCheckIcon className="size-3.5" />
                )}
                {testing ? t("testing") : t("testConnection")}
              </button>
            </StatCell>
          </div>
        </Card>
      ) : null}

      {isConnected ? (
        <MemberCalendarsSetting value={readMembers} provider="gcal" canEdit={canEdit} />
      ) : null}

      {isConnected && outlookWrites ? (
        <Callout tone="info">{t("outlookWrites")}</Callout>
      ) : null}

      {isConnected && canEdit ? (
        <InlineReveal open={open}>
          <GCalConfigForm
            currentCalendarId={status.calendarId}
            onSaved={() => router.refresh()}
            onDisconnect={disconnect}
            disconnecting={disconnecting}
          />
        </InlineReveal>
      ) : null}
    </div>
  );
}

function GCalConfigForm({
  currentCalendarId,
  onSaved,
  onDisconnect,
  disconnecting,
}: {
  currentCalendarId: string | null;
  onSaved: () => void;
  onDisconnect: () => void;
  disconnecting: boolean;
}) {
  const t = useTranslations("features.workspaces.gcalConfigForm");
  const [calendars, setCalendars] = useState<GCalCalendar[] | null>(null);
  const [selected, setSelected] = useState(currentCalendarId ?? "primary");
  const [loading, startLoad] = useSafeRequest();
  const [saving, startSave, saveFailure] = useSafeTransition();

  const markSaved = useDirtyValues([selected]);

  function loadCalendars() {
    startLoad(async () => {
      const result = await listGCalCalendarsAction();
      if (!result.ok) {
        toast.error(result.error ?? t("couldNotLoadCalendars"));
        return;
      }
      setCalendars(result.calendars);
    });
  }

  function save() {
    startSave(async () => {
      const result = await saveGCalSettingsAction({ calendarId: selected });
      if (!result.ok) {
        toast.error(result.error ?? t("saveFailed"));
        return;
      }
      markSaved();
      toast.success(t("saved"));
      onSaved();
    });
  }

  return (
    <Card className="p-6">
      <div className="mb-5 space-y-0.5">
        <h2 className="font-display text-base font-semibold tracking-tight">
          {t("title")}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t("description")}
        </p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="gcal-calendar">{t("calendar")}</Label>
        {calendars === null ? (
          <Button
            variant="outline"
            size="sm"
            onClick={loadCalendars}
            disabled={loading}
          >
            {loading ? <LoaderCircleIcon className="size-3.5 animate-spin" /> : null}
            {loading ? t("loadingCalendars") : t("loadCalendars")}
          </Button>
        ) : (
          <Select
            // A stored id that is not in the list (the "primary" alias) shows
            // the primary calendar, as the native select used to, without
            // changing what gets saved until the user picks one.
            value={
              calendars.some((cal) => cal.id === selected)
                ? selected
                : (calendars.find((cal) => cal.primary) ?? calendars[0])?.id ?? ""
            }
            onValueChange={setSelected}
          >
            <SelectTrigger id="gcal-calendar" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {calendars.map((cal) => (
                <SelectItem key={cal.id} value={cal.id}>
                  {cal.primary ? t("primaryOption", { name: cal.name }) : cal.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>

      <SaveError failure={saveFailure} className="mt-4" />

      <div className="mt-6 flex items-center justify-between gap-3 border-t pt-4">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-destructive hover:text-destructive"
          onClick={onDisconnect}
          disabled={disconnecting}
        >
          {disconnecting ? <LoaderCircleIcon className="size-3.5 animate-spin" /> : null}
          {t("disconnect")}
        </Button>
        <Button onClick={save} disabled={saving}>
          {saving ? <LoaderCircleIcon className="size-3.5 animate-spin" /> : null}
          {t("save")}
        </Button>
      </div>
    </Card>
  );
}
