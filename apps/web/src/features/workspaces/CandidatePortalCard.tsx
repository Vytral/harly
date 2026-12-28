"use client";

import { SidePanel, SidePanelClose } from "@/components/ui/side-panel";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { useConfirm } from "@/components/ui/confirm-dialog";
import { toast } from "@/lib/notification-island/toast";
import Link from "next/link";
import type { Route } from "next";

import {
  savePortalSettingsAction,
  savePortalOAuthAction,
  disconnectPortalOAuthAction,
  savePortalUiOptionsAction,
  saveCandidateResponseDaysAction,
} from "@/features/workspaces/portal-settings-actions";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { Input } from "@/components/ui/input";
import { SecretInput } from "@/components/ui/secret-input";
import { Label } from "@/components/ui/label";
import { GithubIcon } from "@/components/ui/icons/GithubIcon";
import { LinkedinLogo } from "@/components/ui/icons/brands";
import { PortalAuthMethodsSection } from "@/features/workspaces/PortalAuthMethodsSection";
import type {
  PortalAuthConfig,
  PortalAuthRequirements,
} from "@/lib/portal-auth-methods-core";
import { SectionHeader } from "@/features/workspaces/settings-ui";
import {
  CheckIcon,
  LoaderCircleIcon,
  IdCardIcon,
} from "lucide-react";
import { Callout } from "@/components/ui/callout";
import { PortalFacts } from "@/features/portal-setup/PortalFacts";
import type { PortalOverview } from "@/features/portal-setup/overview-model";
import { SaveError } from "@/components/ui/save-error";
import { useDirtyState, useSafeRequest, useSafeToggle, useSafeTransition } from "@/components/ui/use-safe-transition";

// Inline SVG logos , no external deps
function GoogleLogo({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none">
      <path
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
        fill="#4285F4"
      />
      <path
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
        fill="#34A853"
      />
      <path
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
        fill="#FBBC05"
      />
      <path
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
        fill="#EA4335"
      />
    </svg>
  );
}

type PortalOAuthProvider = "google" | "github" | "linkedin";

type OAuthProviderSectionProps = {
  provider: PortalOAuthProvider;
  label: string;
  logo: React.ComponentType<{ className?: string }>;
  configured: boolean;
  savedClientId: string;
  canEdit: boolean;
  description: string;
  redirectUri: string;
};

function OAuthProviderSection({
  provider,
  label,
  logo: Logo,
  configured,
  savedClientId,
  canEdit,
  description,
  redirectUri,
}: OAuthProviderSectionProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [clientId, setClientId] = useState(savedClientId);
  const [clientSecret, setClientSecret] = useState("");
  const [saving, startSave, saveFailure] = useSafeTransition();
  const [disconnecting, startDisconnect] = useSafeRequest();
  const t = useTranslations("features.workspaces.candidatePortalCard");
  const confirm = useConfirm();

  const [dirty, markSaved] = useDirtyState([clientId, clientSecret]);

  function handleOpenChange(next: boolean) {
    if (!next) {
      setClientId(savedClientId);
      setClientSecret("");
    }
    setOpen(next);
  }

  function save() {
    startSave(async () => {
      const result = await savePortalOAuthAction({
        provider,
        clientId,
        clientSecret: clientSecret || undefined,
      });
      if (!result.ok) {
        toast.error(result.error ?? t("couldNotSave"));
        return;
      }
      toast.success(t("providerConnected", { provider: label }));
      setClientSecret("");
      markSaved();
      setOpen(false);
      router.refresh();
    });
  }

  async function disconnect() {
    const ok = await confirm({
      tone: "warning",
      title: t("disconnectTitle", { provider: label }),
      description: t("disconnectBody", { provider: label }),
      confirmLabel: t("disconnect"),
    });
    if (!ok) return;
    startDisconnect(async () => {
      const result = await disconnectPortalOAuthAction(provider);
      if (!result.ok) {
        toast.error(result.error ?? t("couldNotDisconnect"));
        return;
      }
      toast.success(t("providerDisconnected", { provider: label }));
      setClientId("");
      setClientSecret("");
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3.5">
      <div className="flex items-center gap-3">
        <span className="flex size-8 items-center justify-center rounded-lg border bg-muted/50">
          <Logo className="size-4" />
        </span>
        <div>
          <p className="text-sm font-medium">{label}</p>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
      </div>
      <SaveError failure={saveFailure} />
      <div className="flex items-center gap-2">
        {configured ? (
          <span className="flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
            <CheckIcon className="size-3" /> {t("connected")}
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">
            {t("notConfigured")}
          </span>
        )}
        {canEdit ? (
          <SidePanel
      open={open}
      onOpenChange={handleOpenChange}
      trigger={
              <Button
                variant={configured ? "ghost" : "outline"}
                size="sm"
                className={configured ? "text-muted-foreground" : undefined}
              >
                {configured ? t("edit") : t("configure")}
              </Button>
      }
      dirty={dirty}
      busy={saving}
              title={t("configureTitle", { provider: label })}
              description={t("configureDescription", { provider: label })}
              footer={
                <>
                  {configured ? (
                    <Button
                      variant="ghost"
                      className="mr-auto text-destructive hover:text-destructive"
                      onClick={disconnect}
                      disabled={saving || disconnecting}
                    >
                      {disconnecting ? (
                        <LoaderCircleIcon className="size-4 animate-spin" />
                      ) : null}
                      {t("disconnect")}
                    </Button>
                  ) : null}
                  <SidePanelClose>
                    <Button
                      variant="outline"
                      disabled={saving || disconnecting}
                    >
                      {t("cancel")}
                    </Button>
                  </SidePanelClose>
                  <Button
                    onClick={save}
                    disabled={saving || disconnecting || !clientId.trim()}
                  >
                    {saving ? <LoaderCircleIcon className="size-4 animate-spin" /> : null}
                    {t("save")}
                  </Button>
                </>
              }
    >
              <div className="space-y-5">
                <div className="rounded-lg border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
                  <p>{t("credentialsNote")}</p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor={`${provider}-client-id`}>
                    {t("clientIdLabel")}
                  </Label>
                  <Input
                    id={`${provider}-client-id`}
                    value={clientId}
                    onChange={(e) => setClientId(e.target.value)}
                    placeholder={t("clientIdPlaceholder")}
                    autoComplete="off"
                    className="font-mono text-sm"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor={`${provider}-client-secret`}>
                    {t("clientSecretLabel")}{" "}
                    {configured ? (
                      <span className="font-normal text-muted-foreground">
                        {t("clientSecretKeepExisting")}
                      </span>
                    ) : null}
                  </Label>
                  <SecretInput
                    id={`${provider}-client-secret`}
                    value={clientSecret}
                    onChange={(e) => setClientSecret(e.target.value)}
                    placeholder={
                      configured ? "••••••••" : t("clientSecretPlaceholder")
                    }
                    autoComplete="new-password"
                    className="font-mono text-sm"
                  />
                </div>
                <div className="space-y-1.5 rounded-lg bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground">
                  <p>{t("redirectUriLabel")}</p>
                  <p className="break-all font-mono text-foreground">
                    {redirectUri}
                  </p>
                </div>
              </div>
            </SidePanel>
        ) : null}
      </div>
    </div>
  );
}

export function CandidatePortalCard({
  overview,
  canEdit,
  googleConfigured,
  googleClientId,
  githubConfigured,
  githubClientId,
  linkedinConfigured,
  linkedinClientId,
  appUrl,
  showApplicationStatus,
  showHiringTeam,
  responseDays,
  candidateMessages,
  candidateWithdraw,
  authConfig,
  authRequirements,
}: {
  authConfig: PortalAuthConfig;
  authRequirements: PortalAuthRequirements;
  overview: PortalOverview;
  canEdit: boolean;
  googleConfigured: boolean;
  googleClientId: string;
  githubConfigured: boolean;
  githubClientId: string;
  linkedinConfigured: boolean;
  linkedinClientId: string;
  appUrl: string;
  showApplicationStatus: boolean;
  showHiringTeam: boolean;
  responseDays: number | null;
  candidateMessages: boolean;
  candidateWithdraw: boolean;
}) {
  const t = useTranslations("features.workspaces.candidatePortalCard");
  const tMethods = useTranslations("features.workspaces.portalAuthMethodsSection");
  const router = useRouter();
  // Only the methods that are on, in the order the section below lists them.
  const enabledMethodTitles = (Object.keys(authConfig) as (keyof PortalAuthConfig)[])
    .filter((key) => authConfig[key])
    .map((key) => tMethods(`methods.${key}.title`));
  const tSetup = useTranslations("features.portalSetup");
  const { enabled, takenByAnother } = overview;
  const [optimisticEnabled, setOptimisticEnabled] = useState(enabled);
  const [optimisticStatus, setOptimisticStatus] = useState(
    showApplicationStatus,
  );
  const [optimisticHiringTeam, setOptimisticHiringTeam] = useState(
    showHiringTeam,
  );
  const [optimisticMessages, setOptimisticMessages] = useState(candidateMessages);
  const [optimisticWithdraw, setOptimisticWithdraw] = useState(candidateWithdraw);
  const [toggling, startToggle] = useSafeToggle();
  const [savingUi, startSaveUi] = useSafeToggle();

  const googleRedirect = `${appUrl}/api/portal/auth/callback/google`;
  const githubRedirect = `${appUrl}/api/portal/auth/callback/github`;
  const linkedinRedirect = `${appUrl}/api/portal/auth/callback/linkedin`;

  function toggleEnabled(next: boolean) {
    setOptimisticEnabled(next);
    startToggle(async () => {
      const result = await savePortalSettingsAction(next);
      if (!result.ok) {
        setOptimisticEnabled(!next);
        toast.error(result.error ?? t("updateFailed"));
        return;
      }
      toast.success(next ? t("portalEnabled") : t("portalDisabled"));
      router.refresh();
    }, () => setOptimisticEnabled(!next));
  }

  function saveUiOptions(next: {
    showApplicationStatus: boolean;
    showHiringTeam: boolean;
    candidateMessages?: boolean;
    candidateWithdraw?: boolean;
  }) {
    startSaveUi(async () => {
      const result = await savePortalUiOptionsAction(next);
      if (!result.ok) {
        setOptimisticStatus(showApplicationStatus);
        setOptimisticHiringTeam(showHiringTeam);
        setOptimisticMessages(candidateMessages);
        setOptimisticWithdraw(candidateWithdraw);
        toast.error(result.error ?? t("updateFailed"));
        return;
      }
      router.refresh();
    }, () => {
      setOptimisticStatus(showApplicationStatus);
      setOptimisticHiringTeam(showHiringTeam);
      setOptimisticMessages(candidateMessages);
      setOptimisticWithdraw(candidateWithdraw);
    });
  }

  function toggleWithdraw(next: boolean) {
    setOptimisticWithdraw(next);
    saveUiOptions({
      showApplicationStatus: optimisticStatus,
      showHiringTeam: optimisticHiringTeam,
      candidateWithdraw: next,
    });
  }

  function toggleStatus(next: boolean) {
    setOptimisticStatus(next);
    saveUiOptions({
      showApplicationStatus: next,
      showHiringTeam: optimisticHiringTeam,
    });
  }

  function toggleHiringTeam(next: boolean) {
    setOptimisticHiringTeam(next);
    saveUiOptions({
      showApplicationStatus: optimisticStatus,
      showHiringTeam: next,
    });
  }

  function toggleMessages(next: boolean) {
    setOptimisticMessages(next);
    saveUiOptions({
      showApplicationStatus: optimisticStatus,
      showHiringTeam: optimisticHiringTeam,
      candidateMessages: next,
    });
  }

  return (
    <div className="space-y-5">
      {/* Main card */}
      <Card id="candidate-portal" className="gap-0 overflow-hidden p-0">
        <div className="p-6">
          {/* The switch is the one state indicator. */}
          <SectionHeader
            icon={IdCardIcon}
            title={t("portalTitle")}
            description={t("portalDescription")}
            action={
              canEdit ? (
                <label className="flex h-9 items-center gap-2 rounded-[var(--radius-btn)] border border-mist-border bg-pure-snow px-3 text-sm">
                  <Switch
                    checked={optimisticEnabled}
                    disabled={toggling || (takenByAnother && !optimisticEnabled)}
                    onCheckedChange={toggleEnabled}
                    aria-label={t("enablePortalAria")}
                    aria-describedby={takenByAnother ? "portal-taken" : undefined}
                  />
                  <span className="text-muted-foreground">
                    {optimisticEnabled ? t("on") : t("off")}
                  </span>
                </label>
              ) : null
            }
          />

          {takenByAnother ? (
            <Callout id="portal-taken" tone={optimisticEnabled ? "warning" : "info"} className="mt-4">
              {tSetup(optimisticEnabled ? "twoPortals" : "taken")}
            </Callout>
          ) : null}

          {optimisticEnabled && !takenByAnother ? (
            <div className="mt-4 rounded-xl border bg-muted/30 px-4 py-3">
              <p className="text-xs text-muted-foreground">
                {t("portalUrlLabel")}{" "}
                <Link
                  href={"/portal/login" as Route}
                  target="_blank"
                  className="break-all font-mono text-xs text-primary underline-offset-2 hover:underline"
                >
                  {appUrl}/portal
                </Link>
              </p>
            </div>
          ) : null}

          {optimisticEnabled && !overview.emailReady ? (
            <Callout tone="warning" className="mt-3" title={tSetup("noEmailTitle")}>
              {tSetup("noEmailSettings")}{" "}
              <Link href={"/settings/email" as Route} className="font-medium text-primary underline underline-offset-2">
                {tSetup("setUpEmail")}
              </Link>
            </Callout>
          ) : null}

          {!optimisticEnabled && !takenByAnother ? (
            <div className="mt-4 rounded-xl border bg-muted/30 p-4">
              <PortalFacts overview={overview} inSettings />
            </div>
          ) : null}

        </div>

        <div className="grid grid-cols-1 divide-y border-t bg-muted/20 sm:grid-cols-2 sm:divide-x sm:divide-y-0">
          <FeatureCell
            label={t("signInMethodsLabel")}
            value={
              enabledMethodTitles.length > 0
                ? enabledMethodTitles.join(" · ")
                : t("noSignInMethods")
            }
          />
          <FeatureCell
            label={t("candidateViewsLabel")}
            value={t("candidateViews")}
          />
        </div>
      </Card>

      <PortalAuthMethodsSection
        config={authConfig}
        requirements={authRequirements}
        canEdit={canEdit}
      />

      {/* OAuth providers */}
      <div id="portal-oauth">
        <h2 className="mb-3 text-sm font-semibold tracking-tight text-near-ink">
          {t("oauthHeading")}
        </h2>
        <div className="space-y-3">
          <OAuthProviderSection
            key={`google-${googleClientId}`}
            provider="google"
            label="Google"
            logo={GoogleLogo}
            configured={googleConfigured}
            savedClientId={googleClientId}
            canEdit={canEdit}
            description={t("providerDescription", { provider: "Google" })}
            redirectUri={googleRedirect}
          />

          <OAuthProviderSection
            key={`github-${githubClientId}`}
            provider="github"
            label="GitHub"
            logo={GithubIcon}
            configured={githubConfigured}
            savedClientId={githubClientId}
            canEdit={canEdit}
            description={t("providerDescription", { provider: "GitHub" })}
            redirectUri={githubRedirect}
          />

          <OAuthProviderSection
            key={`linkedin-${linkedinClientId}`}
            provider="linkedin"
            label="LinkedIn"
            logo={LinkedinLogo}
            configured={linkedinConfigured}
            savedClientId={linkedinClientId}
            canEdit={canEdit}
            description={t("providerDescription", { provider: "LinkedIn" })}
            redirectUri={linkedinRedirect}
          />
        </div>
      </div>

      {/* UI options */}
      <div>
        <h2 className="mb-3 text-sm font-semibold tracking-tight text-near-ink">
          {t("portalOptionsHeading")}
        </h2>
        {optimisticEnabled ? null : (
          <p className="-mt-2 mb-3 text-xs text-muted-foreground">{t("optionsWhenOff")}</p>
        )}
        <Card className="gap-0 p-0">
          <SettingRows>
            <SettingRow
              htmlFor="portal-show-status"
              descriptionId="portal-show-status-desc"
              title={t("showStatusTitle")}
              description={t("showStatusDescription")}
              control={
                <Switch
                  id="portal-show-status"
                  aria-describedby="portal-show-status-desc"
                  checked={optimisticStatus}
                  onCheckedChange={toggleStatus}
                  disabled={!canEdit || savingUi}
                />
              }
            />
            <ResponseDaysRow saved={responseDays} disabled={!canEdit || !optimisticStatus} />
            <SettingRow
              htmlFor="portal-show-team"
              descriptionId="portal-show-team-desc"
              title={t("showTeamTitle")}
              description={t("showTeamDescription")}
              control={
                <Switch
                  id="portal-show-team"
                  aria-describedby="portal-show-team-desc"
                  checked={optimisticHiringTeam}
                  onCheckedChange={toggleHiringTeam}
                  disabled={!canEdit || savingUi}
                />
              }
            />
            <SettingRow
              htmlFor="portal-messages"
              descriptionId="portal-messages-desc"
              title={t("messagesTitle")}
              description={t("messagesDescription")}
              control={
                <Switch
                  id="portal-messages"
                  aria-describedby="portal-messages-desc"
                  checked={optimisticMessages}
                  onCheckedChange={toggleMessages}
                  disabled={!canEdit || savingUi}
                />
              }
            />
            <SettingRow
              htmlFor="portal-withdraw"
              descriptionId="portal-withdraw-desc"
              title={t("withdrawTitle")}
              description={t("withdrawDescription")}
              control={
                <Switch
                  id="portal-withdraw"
                  aria-describedby="portal-withdraw-desc"
                  checked={optimisticWithdraw}
                  onCheckedChange={toggleWithdraw}
                  disabled={!canEdit || savingUi}
                />
              }
            />
          </SettingRows>
        </Card>
      </div>
    </div>
  );
}

/** The response time told to candidates. Empty tells them nothing. */
function ResponseDaysRow({ saved, disabled }: { saved: number | null; disabled: boolean }) {
  const t = useTranslations("features.workspaces.candidatePortalCard");
  const router = useRouter();
  const [draft, setDraft] = useState(saved?.toString() ?? "");
  const [saving, startSave] = useSafeToggle();

  function commit() {
    const raw = draft.trim();
    const next = raw === "" ? null : Number(raw);
    if (next === saved) return;
    startSave(async () => {
      const result = await saveCandidateResponseDaysAction(next);
      if (!result.ok) {
        setDraft(saved?.toString() ?? "");
        toast.error(result.error ?? t("updateFailed"));
        return;
      }
      toast.success(t("responseDaysSaved"));
      router.refresh();
    }, () => setDraft(saved?.toString() ?? ""));
  }

  return (
    <SettingRow
      htmlFor="portal-response-days"
      descriptionId="portal-response-days-desc"
      title={t("responseDaysTitle")}
      description={t("responseDaysDescription")}
      control={
        <Input
          id="portal-response-days"
          type="number"
          inputMode="numeric"
          min={1}
          max={365}
          aria-describedby="portal-response-days-desc"
          value={draft}
          disabled={disabled || saving}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            }
          }}
          className="h-9 w-24"
        />
      }
    />
  );
}

function FeatureCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="px-5 py-3.5">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </p>
      <p className="mt-0.5 text-sm text-foreground">{value}</p>
    </div>
  );
}
