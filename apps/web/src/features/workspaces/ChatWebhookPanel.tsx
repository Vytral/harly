"use client";

import { StatusRowSlot } from "@/features/integrations/ui/StatusRowSlot";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useConfirmDisconnect } from "@/features/workspaces/useConfirmDisconnect";
import { toast } from "@/lib/notification-island/toast";

import {
  disableChatAction,
  saveChatSettingsAction,
  sendTestChatAction,
} from "@/features/workspaces/chat-settings-actions";
import type { WorkspaceChatStatus } from "@/lib/notify/config";
import {
  IntegrationHeader,
  InlineReveal,
} from "@/features/workspaces/IntegrationDetailShell";
import { StatCell } from "@/features/workspaces/settings-ui";
import { DiscordLogo, TheSvgLogo } from "@/components/ui/icons/brands";
import {
  ArrowUpRightIcon,
  CircleAlertIcon,
  KeyRoundIcon,
  LoaderCircleIcon,
  SendIcon,
  SettingsIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { SecretInput } from "@/components/ui/secret-input";
import { Label } from "@/components/ui/label";
import { SettingRow } from "@/components/ui/setting-row";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { SaveError } from "@/components/ui/save-error";
import { useDirtyValues, useSafeRequest, useSafeToggle, useSafeTransition } from "@/components/ui/use-safe-transition";

type EventOption = { value: string; label: string };

type Provider = "discord" | "teams";

function TeamsLogo({ className }: { className?: string }) {
  return <TheSvgLogo slug="microsoft-teams" alt="Microsoft Teams" className={className} />;
}

const PROVIDERS = {
  discord: {
    name: "Discord",
    Logo: DiscordLogo,
    namespace: "features.workspaces.discordConnectPanel",
    placeholder: "https://discord.com/api/webhooks/000/xxxx",
    docs: "https://support.discord.com/hc/en-us/articles/228383668-Intro-to-Webhooks",
  },
  teams: {
    name: "Teams channel",
    Logo: TeamsLogo,
    namespace: "features.workspaces.teamsConnectPanel",
    placeholder: "https://….environment.api.powerplatform.com/powerautomate/…",
    docs: "https://support.microsoft.com/en-us/office/send-messages-in-teams-using-incoming-webhooks-323660ec-12ca-40b1-a1d3-a3df47e808c4",
  },
} as const;

/** Stored provider names as shown to people. */
const STORED_NAMES = { slack: "Slack", discord: "Discord", teams: "Microsoft Teams" } as const;

/**
 * A chat channel behind a webhook address (Discord or Teams). Both ride the
 * shared chat-settings backend (chat* columns), which holds one address; Slack
 * has its own dedicated OAuth integration.
 */
export function ChatWebhookPanel({
  provider,
  available,
  status,
  events,
  canEdit,
  tileSurface,
  description,
}: {
  provider: Provider;
  /** False where this deployment cannot reach the provider at all. */
  available: boolean;
  status: WorkspaceChatStatus;
  events: EventOption[];
  canEdit: boolean;
  tileSurface?: "light" | "dark";
  description: string;
}) {
  const { name, Logo, namespace } = PROVIDERS[provider];
  const t = useTranslations(namespace);
  const router = useRouter();
  // The shared chat config is this channel only when the stored provider is.
  const isConnected = status.hasWebhook && status.provider === provider;
  const [open, setOpen] = useState(isConnected);
  const [togglePending, startToggle] = useSafeToggle();

  const statusTone = isConnected ? (status.enabled ? "success" : "neutral") : "neutral";
  const statusLabel = isConnected
    ? status.enabled
      ? t("connected")
      : t("disabled")
    : t("notConnected");

  function toggleEnabled(next: boolean) {
    if (!isConnected) return;
    startToggle(async () => {
      const result = next
        ? await saveChatSettingsAction({
            enabled: true,
            provider,
            events: status.events,
          })
        : await disableChatAction(provider);
      if (!result.ok) {
        toast.error(result.error ?? t("updateFailed"));
        return;
      }
      toast.success(next ? t("notificationsOn") : t("notificationsOff"));
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      <IntegrationHeader
        logo={Logo}
        tileSurface={tileSurface}
        name={name}
        description={description}
        statusLabel={statusLabel}
        statusTone={statusTone}
        action={
          canEdit && available && status.encryptionReady ? (
            <>
              <Button
                variant={isConnected ? "outline" : "default"}
                onClick={() => setOpen((v) => !v)}
                aria-expanded={open}
              >
                {isConnected ? (
                  <SettingsIcon className="size-4" />
                ) : (
                  <KeyRoundIcon className="size-4" />
                )}
                {isConnected
                  ? open
                    ? t("hideSettings")
                    : t("manage")
                  : t("connect")}
              </Button>
              {isConnected ? (
                <label className="flex h-9 items-center gap-2 rounded-[var(--radius-btn)] border border-mist-border bg-pure-snow px-3 text-sm">
                  <Switch
                    checked={status.enabled}
                    disabled={togglePending}
                    onCheckedChange={toggleEnabled}
                    aria-label={t("enableAria")}
                  />
                  <span className="text-muted-foreground">
                    {status.enabled ? t("on") : t("off")}
                  </span>
                </label>
              ) : null}
            </>
          ) : null
        }
      />
      <StatusRowSlot />

      {!available ? (
        <p className="rounded-xl border border-warning-clay/30 bg-warning-clay/5 px-3 py-2 text-sm text-warning-clay">
          {t("unavailable")}
        </p>
      ) : null}

      {!status.encryptionReady ? (
        <div className="flex items-start gap-2 rounded-xl border border-warning-clay/30 bg-warning-clay/5 px-3 py-2 text-sm text-warning-clay">
          <CircleAlertIcon className="mt-0.5 size-4 shrink-0" />
          <p>
            {t.rich("encryptionKeyMissing", {
              code: (chunks) => (
                <code className="font-mono text-xs">{chunks}</code>
              ),
            })}
          </p>
        </div>
      ) : null}

      {isConnected ? (
        <Card className="overflow-hidden p-0">
          <div className="grid grid-cols-1 divide-y sm:grid-cols-2 sm:divide-x sm:divide-y-0">
            <StatCell label={t("destination")}>
              <Logo className="size-4" />
              {t("destinationValue")}
            </StatCell>
            <StatCell label={t("events")}>
              <span className="text-muted-foreground">
                {status.events.length === 0
                  ? t("noneSelected")
                  : t("subscribedCount", { count: status.events.length })}
              </span>
            </StatCell>
          </div>
        </Card>
      ) : null}

      {canEdit && available ? (
        <InlineReveal open={open}>
          <ChatWebhookForm
            provider={provider}
            status={status}
            connected={isConnected}
            events={events}
            onSaved={() => router.refresh()}
          />
        </InlineReveal>
      ) : null}
    </div>
  );
}

function ChatWebhookForm({
  provider,
  status,
  connected,
  events,
  onSaved,
}: {
  provider: Provider;
  status: WorkspaceChatStatus;
  connected: boolean;
  events: EventOption[];
  onSaved: () => void;
}) {
  const router = useRouter();
  const [webhookUrl, setWebhookUrl] = useState("");
  const [selected, setSelected] = useState<string[]>(
    connected && status.events.length > 0
      ? status.events
      : events.map((e) => e.value),
  );
  const [enabled, setEnabled] = useState(connected ? status.enabled : true);
  const [testing, startTest] = useSafeRequest();
  const [saving, startSave, saveFailure] = useSafeTransition();
  const [disconnecting, startDisconnect] = useSafeRequest();
  const confirmDisconnect = useConfirmDisconnect();
  const [replace, setReplace] = useState(false);
  const { namespace, placeholder, docs } = PROVIDERS[provider];
  const t = useTranslations(namespace);
  // One address per workspace: saving here would drop the other channel's.
  const other = status.hasWebhook && status.provider && status.provider !== provider ? STORED_NAMES[status.provider] : null;

  const markSaved = useDirtyValues([webhookUrl, selected, enabled]);

  function toggleEvent(value: string) {
    setSelected((prev) =>
      prev.includes(value) ? prev.filter((v) => v !== value) : [...prev, value],
    );
  }

  const canTest = webhookUrl.trim().length > 0 || connected;

  function runTest() {
    startTest(async () => {
      const result = await sendTestChatAction({
        provider,
        webhookUrl: webhookUrl || undefined,
      });
      if (!result.ok) {
        toast.error(result.error ?? t("testFailed"));
        return;
      }
      toast.success(t("testSent"));
    });
  }

  function save() {
    startSave(async () => {
      const result = await saveChatSettingsAction({
        enabled,
        provider,
        webhookUrl: webhookUrl || undefined,
        replace,
        events: selected,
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

  async function disconnect() {
    if (!(await confirmDisconnect(provider))) return;
    startDisconnect(async () => {
      const result = await disableChatAction(provider);
      if (!result.ok) {
        toast.error(result.error ?? t("couldNotDisconnect"));
        return;
      }
      toast.success(t("disconnectedToast"));
      router.refresh();
    });
  }

  return (
    <Card className="p-6">
      <div className="mb-5 flex items-start justify-between gap-4">
        <div className="space-y-0.5">
          <h2 className="font-display text-base font-semibold tracking-tight">
            {connected ? t("manageConnection") : t("connectTitle")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t("webhookNote")}
          </p>
        </div>
        <a
          href={docs}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-near-ink transition-colors hover:text-near-ink-hover"
        >
          {t("webhookDocs")}
          <ArrowUpRightIcon className="size-3.5" />
        </a>
      </div>

      <div className="space-y-5">
        <div className="space-y-2">
          <Label htmlFor={`${provider}-webhook`}>{t("webhookUrlLabel")}</Label>
          <SecretInput
            id={`${provider}-webhook`}
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            placeholder={
              connected
                ? t("webhookUrlStoredPlaceholder")
                : placeholder
            }
            className="font-mono text-xs"
          />
          <p className="text-xs text-muted-foreground">
            {t("webhookSetupHelp")}
          </p>
        </div>

        {other ? (
          <label className="flex items-start gap-2 rounded-[var(--radius-inner)] border border-warning-clay/30 bg-warning-clay/5 px-4 py-3 text-sm text-near-ink">
            <input type="checkbox" className="mt-0.5 size-4 shrink-0" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
            <span>{t("replaceOther", { other })}</span>
          </label>
        ) : null}

        <div className="space-y-2">
          <Label>{t("notifyOn")}</Label>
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

        <SettingRow
          htmlFor="chatwebhookpanel-switch-1"
          className="rounded-[var(--radius-inner)] border border-hairline px-4 py-3"
          title={t("enableTitle")}
          description={t("enableDescription")}
          control={<Switch id="chatwebhookpanel-switch-1" checked={enabled} onCheckedChange={setEnabled} />}
        />
      </div>

      <SaveError failure={saveFailure} className="mt-4" />

      <div className="mt-6 flex items-center justify-between gap-3 border-t pt-4">
        {connected ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-destructive hover:text-destructive"
            onClick={disconnect}
            disabled={disconnecting}
          >
            {disconnecting ? <LoaderCircleIcon className="size-3.5 animate-spin" /> : null}
            {t("disconnect")}
          </Button>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={runTest}
            disabled={testing || !canTest}
          >
            {testing ? (
              <LoaderCircleIcon className="size-4 animate-spin" />
            ) : (
              <SendIcon className="size-4" />
            )}
            {t("sendTest")}
          </Button>
          <Button onClick={save} disabled={saving || Boolean(other && !replace)}>
            {saving ? <LoaderCircleIcon className="size-4 animate-spin" /> : null}
            {t("save")}
          </Button>
        </div>
      </div>
    </Card>
  );
}
