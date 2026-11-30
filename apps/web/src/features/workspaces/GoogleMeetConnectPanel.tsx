"use client";

import { IntegrationHealthNotice } from "@/features/integrations/health/ui/IntegrationHealthNotice";
import type { IntegrationHealthView } from "@/features/integrations/health/model";
import { providerStatusLabel, providerStatusTone } from "@/features/integrations/health/connection-label";
import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "@/lib/notification-island/toast";

import {
  disconnectGCalAction,
  testGCalConnectionAction,
} from "@/features/workspaces/gcal-settings-actions";
import type { WorkspaceGCalStatus } from "@/lib/gcal/config";
import {
  IntegrationHeader,
  InlineReveal,
} from "@/features/workspaces/IntegrationDetailShell";
import { StatCell } from "@/features/workspaces/settings-ui";
import { GoogleMeetLogo, GoogleCalendarLogo } from "@/components/ui/icons/brands";
import {
  ArrowUpRightIcon,
  BadgeCheckIcon,
  CircleAlertIcon,
  LoaderCircleIcon,
  SettingsIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

/**
 * Google Meet shares the Google Calendar OAuth connection (same token, same
 * DB row, same callback). This panel surfaces Meet's identity and reuses the
 * GCal actions: connecting flips both cards, disconnecting clears both.
 * Calendar selection lives on the Google Calendar card.
 */
export function GoogleMeetConnectPanel({
  status,
  canEdit,
  workspaceId,
  tileSurface,
  description,
  health,
}: {
  health?: IntegrationHealthView;
  status: WorkspaceGCalStatus;
  canEdit: boolean;
  workspaceId: string;
  tileSurface?: "light" | "dark";
  description: string;
}) {
  const t = useTranslations("features.workspaces.googleMeetConnectPanel");
  const router = useRouter();
  const isConnected = status.hasRefreshToken;
  const [open, setOpen] = useState(isConnected);
  const [disconnecting, startDisconnect] = useTransition();
  const [testing, startTest] = useTransition();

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
        // The server clears a revoked token on invalid_grant; refresh so the
        // panel immediately exposes the reconnect action.
        router.refresh();
      }
    });
  }

  return (
    <div className="space-y-6">
      <IntegrationHeader
        logo={GoogleMeetLogo}
        tileSurface={tileSurface}
        name="Google Meet"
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
            ) : (
              <Button disabled>
                <GoogleCalendarLogo className="size-4" />
                {t("credentialsNotSet")}
              </Button>
            )
          ) : null
        }
      />
      {health ? <IntegrationHealthNotice health={health} reconnectHref={installUrl} /> : null}

      {!status.hasCredentials && !isConnected ? (
        <div className="flex items-start gap-2 rounded-xl border border-warning-clay/30 bg-warning-clay/5 px-3 py-2 text-sm text-warning-clay">
          <CircleAlertIcon className="mt-0.5 size-4 shrink-0" />
          <p>
            {t.rich("credentialsHelp", {
              code: (chunks) => <code className="font-mono text-xs">{chunks}</code>,
            })}
          </p>
        </div>
      ) : null}

      {isConnected ? (
        <Card className="overflow-hidden p-0">
          <div className="grid grid-cols-1 divide-y sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            <StatCell label={t("account")}>
              <GoogleCalendarLogo className="size-4" />
              {status.accountEmail ?? t("notConnected")}
            </StatCell>
            <StatCell label={t("meet")}>
              {status.enabled ? (
                <>
                  <BadgeCheckIcon className="size-3.5 text-near-ink" />
                  {t("ready")}
                </>
              ) : (
                t("notEnabled")
              )}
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

      {isConnected && canEdit ? (
        <InlineReveal open={open}>
          <Card className="p-6">
            <div className="mb-5 space-y-0.5">
              <h2 className="font-display text-base font-semibold tracking-tight">
                Google Meet
              </h2>
              <p className="text-sm text-muted-foreground">
                {t("description")}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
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
              <Button asChild size="sm" variant="outline">
                <Link href="/settings/integrations/google-calendar">
                  {t("manageCalendar")}
                  <ArrowUpRightIcon className="size-3.5" />
                </Link>
              </Button>
            </div>
          </Card>
        </InlineReveal>
      ) : null}
    </div>
  );
}
