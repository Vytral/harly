"use client";

import { useBrowserOrigin } from "@/lib/date-hydration";
import { StatusRowSlot } from "@/features/integrations/ui/StatusRowSlot";
import type { IntegrationHealthView } from "@/features/integrations/health/model";
import { providerStatusLabel, providerStatusTone } from "@/features/integrations/health/connection-label";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useConfirmDisconnect } from "@/features/workspaces/useConfirmDisconnect";
import { toast } from "@/lib/notification-island/toast";

import {
  disconnectOutlookAction,
  listOutlookCalendarsAction,
  saveOutlookCredentialsAction,
  saveOutlookSettingsAction,
  testOutlookAction,
  type OutlookCalendarItem,
} from "@/features/workspaces/outlook-settings-actions";
import type { WorkspaceOutlookStatus } from "@/lib/outlook/config";
import {
  IntegrationHeader,
  InlineReveal,
} from "@/features/workspaces/IntegrationDetailShell";
import { StatCell } from "@/features/workspaces/settings-ui";
import { MicrosoftOutlookLogo } from "@/components/ui/icons/brands";
import {
  ArrowUpRightIcon,
  CircleAlertIcon,
  LoaderCircleIcon,
  SendIcon,
  SettingsIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { MemberCalendarsSetting } from "@/features/workspaces/MemberCalendarsSetting";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { SecretInput } from "@/components/ui/secret-input";
import { Label } from "@/components/ui/label";
import { SettingRow } from "@/components/ui/setting-row";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { SaveError } from "@/components/ui/save-error";
import { useDirtyValues, useSafeRequest, useSafeToggle, useSafeTransition } from "@/components/ui/use-safe-transition";

type EventOption = { value: string; label: string };

export function OutlookConnectPanel({
  status,
  events,
  canEdit,
  workspaceId,
  name,
  tileSurface,
  description,
  health,
  accountKind,
  googleConnected,
  readMembers,
}: {
  accountKind: "work" | "personal" | "unknown" | null;
  readMembers: boolean | null;
  /** Google Calendar is connected too: only one of them is written to. */
  googleConnected: boolean;
  health?: IntegrationHealthView;
  status: WorkspaceOutlookStatus;
  events: EventOption[];
  canEdit: boolean;
  workspaceId: string;
  name: string;
  tileSurface?: "light" | "dark";
  description: string;
}) {
  const t = useTranslations("features.workspaces.outlookConnectPanel");
  const router = useRouter();
  const isConnected = status.hasToken;
  const [open, setOpen] = useState(isConnected || !status.hasCredentials);
  const [togglePending, startToggle] = useSafeToggle();
  const [disconnecting, startDisconnect] = useSafeRequest();
  const confirmDisconnect = useConfirmDisconnect();

  const statusTone = providerStatusTone(health, isConnected ? (status.enabled ? "success" : "neutral") : "neutral");
  const statusLabel = providerStatusLabel(health, isConnected
    ? status.enabled
      ? t("statusConnected")
      : t("statusDisabled")
    : t("statusNotConnected"));

  const installUrl = `/api/integrations/outlook/install?ws=${workspaceId}`;

  function toggleEnabled(next: boolean) {
    if (!isConnected) return;
    if (next && !status.calendarId) {
      toast.error(t("selectCalendarFirst"));
      return;
    }
    startToggle(async () => {
      const result = await saveOutlookSettingsAction({
        enabled: next,
        calendarId: status.calendarId ?? "",
        events: status.events,
        writeCalendar: status.writesCalendar,
      });
      if (!result.ok) {
        toast.error(result.error ?? t("couldNotUpdate"));
        return;
      }
      toast.success(
        next ? t("notificationsOn") : t("notificationsOff"),
      );
      router.refresh();
    });
  }

  async function disconnect() {
    if (!(await confirmDisconnect("microsoft"))) return;
    startDisconnect(async () => {
      const result = await disconnectOutlookAction();
      if (!result.ok) {
        toast.error(result.error ?? t("couldNotDisconnect"));
        return;
      }
      toast.success(t("disconnected"));
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      <IntegrationHeader
        logo={MicrosoftOutlookLogo}
        tileSurface={tileSurface}
        name={name}
        description={description}
        statusLabel={statusLabel}
        statusTone={statusTone}
        action={
          canEdit ? (
            isConnected ? (
              <>
                <Button
                  variant="outline"
                  onClick={() => setOpen((v) => !v)}
                  aria-expanded={open}
                >
                  <SettingsIcon className="size-4" />
                  {open ? t("hideSettings") : t("manage")}
                </Button>
                <label className="flex h-9 items-center gap-2 rounded-[var(--radius-btn)] border border-mist-border bg-pure-snow px-3 text-sm">
                  <Switch
                    checked={status.enabled}
                    disabled={togglePending}
                    onCheckedChange={toggleEnabled}
                    aria-label={t("enableNotifications")}
                  />
                  <span className="text-muted-foreground">
                    {status.enabled ? t("on") : t("off")}
                  </span>
                </label>
              </>
            ) : status.hasCredentials ? (
              <Button asChild>
                <a href={installUrl}>
                  <MicrosoftOutlookLogo className="size-4" />
                  {t("connectMicrosoft")}
                </a>
              </Button>
            ) : status.encryptionReady ? (
              <Button onClick={() => setOpen((v) => !v)} aria-expanded={open}>
                <MicrosoftOutlookLogo className="size-4" />
                {t("setUp")}
              </Button>
            ) : null
          ) : null
        }
      />
      <StatusRowSlot />

      {!status.encryptionReady && !isConnected ? (
        <div className="flex items-start gap-2 rounded-xl border border-warning-clay/30 bg-warning-clay/5 px-3 py-2 text-sm text-warning-clay">
          <CircleAlertIcon className="mt-0.5 size-4 shrink-0" />
          <p>
            {t.rich("encryptionKeyNotice", {
              code: (chunks) => <code className="font-mono text-xs">{chunks}</code>,
            })}
          </p>
        </div>
      ) : null}

      {isConnected ? (
        <Card className="overflow-hidden p-0">
          <div className="grid grid-cols-1 divide-y sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            <StatCell label={t("account")}>
              <MicrosoftOutlookLogo className="size-4" />
              {status.accountEmail ?? t("statusNotConnected")}
            </StatCell>
            <StatCell label={t("calendar")}>
              {status.calendarId ? t("calendarSelected") : t("calendarNotSelected")}
            </StatCell>
            <StatCell label={t("events")}>
              <span className="text-muted-foreground">
                {t("eventsSummary", { count: status.events.length })}
              </span>
            </StatCell>
          </div>
        </Card>
      ) : null}

      {isConnected ? (
        <MemberCalendarsSetting value={readMembers} provider="outlook" canEdit={canEdit} />
      ) : null}

      {canEdit ? (
        <InlineReveal open={open}>
          {isConnected ? (
            <OutlookConfigForm
              status={status}
              events={events}
              accountKind={accountKind}
              googleConnected={googleConnected}
              onSaved={() => router.refresh()}
              onDisconnect={disconnect}
              disconnecting={disconnecting}
            />
          ) : !status.hasCredentials ? (
            <OutlookCredentialsForm onSaved={() => router.refresh()} />
          ) : null}
        </InlineReveal>
      ) : null}
    </div>
  );
}

function OutlookCredentialsForm({ onSaved }: { onSaved: () => void }) {
  const origin = useBrowserOrigin();
  const t = useTranslations("features.workspaces.outlookConnectPanel");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [saving, startSave, saveFailure] = useSafeTransition();

  const markSaved = useDirtyValues([clientId, clientSecret]);

  function save() {
    startSave(async () => {
      const result = await saveOutlookCredentialsAction({
        clientId,
        clientSecret,
      });
      if (!result.ok) {
        toast.error(result.error ?? t("couldNotSave"));
        return;
      }
      markSaved();
      toast.success(t("credentials.credentialsSaved"));
      onSaved();
    });
  }

  const redirectUrl = origin ? `${origin}/api/integrations/outlook/callback` : "";

  return (
    <Card className="p-6">
      <div className="mb-5 flex items-start justify-between gap-4">
        <div className="space-y-0.5">
          <h2 className="font-display text-base font-semibold tracking-tight">
            {t("credentials.title")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t("credentials.description")}
          </p>
        </div>
        <a
          href="https://portal.azure.com/#blade/Microsoft_AAD_RegisteredApps/ApplicationsListBlade"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-near-ink transition-colors hover:text-near-ink-hover"
        >
          {t("credentials.azurePortal")}
          <ArrowUpRightIcon className="size-3.5" />
        </a>
      </div>

      <div className="space-y-4">
        <div className="rounded-lg border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground space-y-1.5">
          <p className="font-medium text-foreground">{t("credentials.howTo")}</p>
          <ol className="list-decimal space-y-1 pl-4">
            <li>
              {t.rich("credentials.step1", {
                link: (chunks) => (
                  <a
                    href="https://portal.azure.com/#blade/Microsoft_AAD_RegisteredApps/ApplicationsListBlade"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline"
                  >
                    {chunks}
                  </a>
                ),
              })}
            </li>
            <li>
              {t.rich("credentials.step2", {
                code: (chunks) => <code>{chunks}</code>,
                redirectUrl,
              })}
            </li>
            <li>{t("credentials.step3")}</li>
            <li>{t("credentials.step4")}</li>
          </ol>
        </div>

        <div className="space-y-2">
          <Label htmlFor="outlook-client-id">{t("credentials.clientIdLabel")}</Label>
          <Input
            id="outlook-client-id"
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder={t("credentials.clientIdPlaceholder")}
            autoComplete="off"
            className="font-mono text-xs"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="outlook-client-secret">{t("credentials.clientSecretLabel")}</Label>
          <SecretInput
            id="outlook-client-secret"
            value={clientSecret}
            onChange={(e) => setClientSecret(e.target.value)}
            placeholder={t("credentials.clientSecretPlaceholder")}
            className="font-mono text-xs"
          />
          <p className="text-xs text-muted-foreground">
            {t("credentials.secretHelp")}
          </p>
        </div>
      </div>

      <SaveError failure={saveFailure} className="mt-4" />

      <div className="mt-6 flex justify-end">
        <Button
          onClick={save}
          disabled={saving || !clientId.trim() || !clientSecret.trim()}
        >
          {saving ? <LoaderCircleIcon className="size-4 animate-spin" /> : null}
          {t("credentials.saveCredentials")}
        </Button>
      </div>
    </Card>
  );
}

function OutlookConfigForm({
  status,
  events,
  accountKind,
  googleConnected,
  onSaved,
  onDisconnect,
  disconnecting,
}: {
  accountKind: "work" | "personal" | "unknown" | null;
  googleConnected: boolean;
  status: WorkspaceOutlookStatus;
  events: EventOption[];
  onSaved: () => void;
  onDisconnect: () => void;
  disconnecting: boolean;
}) {
  const t = useTranslations("features.workspaces.outlookConnectPanel");
  const [calendars, setCalendars] = useState<OutlookCalendarItem[]>([]);
  const [loadingCalendars, startLoadCalendars] = useSafeRequest();
  const [calendarId, setCalendarId] = useState(status.calendarId ?? "");
  const [selected, setSelected] = useState<string[]>(
    status.events.length > 0 ? status.events : events.map((e) => e.value),
  );
  const [enabled, setEnabled] = useState(status.enabled);
  const [writeCalendar, setWriteCalendar] = useState(status.writesCalendar);
  const [testing, startTest] = useSafeRequest();
  const [saving, startSave, saveFailure] = useSafeTransition();
  const [loaded, setLoaded] = useState(false);

  const markSaved = useDirtyValues([calendarId, selected, enabled, writeCalendar]);

  function loadCalendars() {
    startLoadCalendars(async () => {
      const result = await listOutlookCalendarsAction();
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setCalendars(result.calendars);
      setLoaded(true);
    });
  }

  function toggleEvent(value: string) {
    setSelected((prev) =>
      prev.includes(value) ? prev.filter((v) => v !== value) : [...prev, value],
    );
  }

  function runTest() {
    startTest(async () => {
      const result = await testOutlookAction();
      if (!result.ok) {
        toast.error(result.error ?? t("testFailed"));
        return;
      }
      toast.success(t("testEmailSent"));
    });
  }

  function save() {
    if (!calendarId) {
      toast.error(t("selectCalendarFirst"));
      return;
    }
    startSave(async () => {
      const result = await saveOutlookSettingsAction({
        enabled,
        calendarId,
        events: selected,
        writeCalendar,
      });
      if (!result.ok) {
        toast.error(result.error ?? t("couldNotSave"));
        return;
      }
      markSaved();
      toast.success(t("settingsSaved"));
      onSaved();
    });
  }

  return (
    <Card className="p-6">
      <div className="mb-5 space-y-0.5">
        <h2 className="font-display text-base font-semibold tracking-tight">
          {t("config.title")}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t("connectedTo", { account: status.accountEmail ?? "Outlook" })}
        </p>
      </div>

      <div className="space-y-5">
        <div className="space-y-2">
          <Label>{t("calendar")}</Label>
          {!loaded ? (
            <Button
              variant="outline"
              className="w-full"
              onClick={loadCalendars}
              disabled={loadingCalendars}
            >
              {loadingCalendars ? <LoaderCircleIcon className="size-4 animate-spin" /> : null}
              {t("config.loadCalendars")}
            </Button>
          ) : (
            <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border p-2">
              {calendars.length === 0 ? (
                <p className="py-2 text-center text-sm text-muted-foreground">
                  {t("config.noCalendars")}
                </p>
              ) : (
                calendars.map((cal) => (
                  <button
                    key={cal.id}
                    type="button"
                    onClick={() => setCalendarId(cal.id)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors",
                      calendarId === cal.id
                        ? "bg-sage-wash font-medium text-sage-ink"
                        : "hover:bg-muted",
                    )}
                  >
                    {cal.name}
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        <div className="space-y-2">
          <Label>{t("config.notifyOn")}</Label>
          <div className="flex flex-wrap gap-1.5">
            {events.map((event) => (
              <button
                key={event.value}
                type="button"
                onClick={() => toggleEvent(event.value)}
                className={cn(
                  "rounded-lg border px-2.5 py-1.5 text-left text-xs font-medium transition-colors",
                  selected.includes(event.value)
                    ? "border-near-ink/40 bg-sage-wash/50 text-sage-ink"
                    : "bg-card text-muted-foreground hover:border-foreground/15 hover:text-foreground",
                )}
              >
                {event.label}
              </button>
            ))}
          </div>
        </div>

        {accountKind === "personal" ? (
          <Callout tone="info">{t("config.personalAccount")}</Callout>
        ) : accountKind === "unknown" ? (
          <p className="text-xs text-muted-foreground">{t("config.accountUnknown")}</p>
        ) : null}

        <SettingRow
          htmlFor="outlookconnectpanel-write"
          className="rounded-[var(--radius-inner)] border border-hairline px-4 py-3"
          title={t("config.writeTitle")}
          description={
            googleConnected ? t("config.writeInsteadOfGoogle") : t("config.writeDescription")
          }
          control={
            <Switch
              id="outlookconnectpanel-write"
              checked={enabled && writeCalendar}
              disabled={!enabled}
              onCheckedChange={setWriteCalendar}
            />
          }
        />

        <SettingRow
          htmlFor="outlookconnectpanel-switch-1"
          className="rounded-[var(--radius-inner)] border border-hairline px-4 py-3"
          title={t("config.enableTitle")}
          description={t("config.enableDescription")}
          control={<Switch id="outlookconnectpanel-switch-1" checked={enabled} onCheckedChange={setEnabled} />}
        />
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
          {t("config.disconnect")}
        </Button>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={runTest}
            disabled={testing || !calendarId}
          >
            {testing ? (
              <LoaderCircleIcon className="size-4 animate-spin" />
            ) : (
              <SendIcon className="size-4" />
            )}
            {t("config.sendTest")}
          </Button>
          <Button onClick={save} disabled={saving || !calendarId}>
            {saving ? <LoaderCircleIcon className="size-4 animate-spin" /> : null}
            {t("save")}
          </Button>
        </div>
      </div>
    </Card>
  );
}
