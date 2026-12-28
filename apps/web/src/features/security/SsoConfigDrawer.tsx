"use client";

import { SidePanel } from "@/components/ui/side-panel";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { useConfirm } from "@/components/ui/confirm-dialog";
import { toast } from "@/lib/notification-island/toast";
import {
  ExternalLink,
  Eye,
  EyeOff,
  LoaderCircleIcon,
  Trash2,
} from "lucide-react";

import {
  saveOAuthProviderAction,
  deleteOAuthProviderAction,
  type OAuthProvider,
  type OAuthProviderConfig,
} from "@/features/security/actions";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SaveError } from "@/components/ui/save-error";
import { useSafeRequest, useSafeTransition } from "@/components/ui/use-safe-transition";

type ProviderInfo = {
  id: OAuthProvider;
  name: string;
  docsUrl: string;
  docsLabel: string;
  environmentVariables: string;
};

const PROVIDERS: ProviderInfo[] = [
  {
    id: "google",
    name: "Google Workspace",
    docsUrl: "https://console.cloud.google.com/apis/credentials",
    docsLabel: "Google Cloud Console",
    environmentVariables: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET",
  },
  {
    id: "microsoft",
    name: "Microsoft / Entra ID",
    docsUrl:
      "https://portal.azure.com/#blade/Microsoft_AAD_IAM/ActiveDirectoryMenuBlade/RegisteredApps",
    docsLabel: "Azure Portal",
    environmentVariables: "MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET",
  },
  {
    id: "github",
    name: "GitHub",
    docsUrl: "https://github.com/settings/developers",
    docsLabel: "GitHub Developer Settings",
    environmentVariables: "GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET",
  },
];

export function SsoConfigDrawer({
  provider,
  existingConfig,
}: {
  provider: OAuthProvider;
  existingConfig?: OAuthProviderConfig;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, startSave, saveFailure] = useSafeTransition();
  const [deleting, startDelete] = useSafeRequest();

  const [clientId, setClientId] = useState(existingConfig?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [enabled, setEnabled] = useState(existingConfig?.enabled ?? true);

  const t = useTranslations("features.security.ssoConfigDrawer");
  const confirm = useConfirm();
  const info = PROVIDERS.find((p) => p.id === provider)!;
  const isEditing = Boolean(existingConfig);

  function reset() {
    setClientId(existingConfig?.clientId ?? "");
    setClientSecret("");
    setShowSecret(false);
    setEnabled(existingConfig?.enabled ?? true);
  }

  const dirty =
    open &&
      (clientId !== (existingConfig?.clientId ?? "") ||
        clientSecret !== "" ||
        enabled !== (existingConfig?.enabled ?? true));

  function handleOpenChange(next: boolean) {
    if (!next) reset();
    setOpen(next);
  }

  function save() {
    startSave(async () => {
      // For new configs, require both fields. For editing, allow secret to be empty (keep existing).
      if (!clientId.trim()) {
        toast.error(t("errors.clientIdRequired"));
        return;
      }
      if (!isEditing && !clientSecret.trim()) {
        toast.error(t("errors.clientSecretRequired"));
        return;
      }
      if (isEditing && !clientSecret.trim()) {
        // Keep existing secret - just update clientId and enabled
        // We'll handle this by only sending clientId
      }

      const result = await saveOAuthProviderAction({
        provider,
        clientId: clientId.trim(),
        clientSecret: clientSecret.trim() || undefined,
        enabled,
      });

      if (!result.ok) {
        toast.error(result.error ?? t("errors.saveFailed"));
        return;
      }

      toast.success(t("toasts.saved", { name: info.name }));
      handleOpenChange(false);
      router.refresh();
    });
  }

  async function remove() {
    if (!existingConfig) return;
    const ok = await confirm({
      tone: "destructive",
      title: t("removeTitle", { name: info.name }),
      description: t("removeBody", { name: info.name }),
      confirmLabel: t("remove"),
      reversible: false,
    });
    if (!ok) return;
    startDelete(async () => {
      const result = await deleteOAuthProviderAction(existingConfig.id);
      if (!result.ok) {
        toast.error(result.error ?? t("errors.deleteFailed"));
        return;
      }
      toast.success(t("toasts.removed", { name: info.name }));
      handleOpenChange(false);
      router.refresh();
    });
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={handleOpenChange}
      trigger={
        <Button variant="outline" size="sm">
          {isEditing ? t("configure") : t("setUp")}
        </Button>
      }
      dirty={dirty}
      busy={saving || deleting}
        title={t("title", { name: info.name })}
        description={t(`providers.${info.id}.description`)}
        footer={
          isEditing ? (
            <>
              <Button
                variant="ghost"
                className="mr-auto text-destructive hover:text-destructive"
                disabled={saving || deleting}
                onClick={remove}
              >
                {deleting ? (
                  <LoaderCircleIcon className="size-4 animate-spin" />
                ) : (
                  <Trash2 className="size-4" />
                )}
                {t("remove")}
              </Button>
              <Button
                variant="outline"
                disabled={saving}
                onClick={() => handleOpenChange(false)}
              >
                {t("cancel")}
              </Button>
              <Button onClick={save} disabled={saving || !clientId.trim()}>
                {saving ? <LoaderCircleIcon className="size-4 animate-spin" /> : null}
                {t("save")}
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="outline"
                disabled={saving}
                onClick={() => handleOpenChange(false)}
              >
                {t("cancel")}
              </Button>
              <Button
                onClick={save}
                disabled={saving || !clientId.trim() || !clientSecret.trim()}
              >
                {saving ? <LoaderCircleIcon className="size-4 animate-spin" /> : null}
                {t("save")}
              </Button>
            </>
          )
        }
    >
        <div className="space-y-5">
          {/* Link to provider docs */}
          <a
            href={info.docsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
          >
            <ExternalLink className="size-3" />
            {t("openDocs", { label: info.docsLabel })}
          </a>

          {/* Client ID */}
          <div className="space-y-2">
            <Label htmlFor={`client-id-${provider}`}>{t("clientId")}</Label>
            <Input
              id={`client-id-${provider}`}
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder={t(`providers.${info.id}.clientIdPlaceholder`)}
              autoComplete="off"
            />
            <p className="text-xs text-muted-foreground">
              {t.rich("serverFallback", { environmentVariables: info.environmentVariables, code: (chunks) => <code>{chunks}</code> })}
            </p>
          </div>

          {/* Client Secret */}
          <div className="space-y-2">
            <Label htmlFor={`client-secret-${provider}`}>
              {t("clientSecret")}
              {isEditing && !clientSecret && (
                <span className="ml-2 text-xs text-muted-foreground">
                  {t("keepCurrentSecret")}
                </span>
              )}
            </Label>
            <div className="relative">
              <Input
                id={`client-secret-${provider}`}
                type={showSecret ? "text" : "password"}
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                placeholder={isEditing ? "••••••••" : t("secretPlaceholder")}
                autoComplete="off"
              />
              <button
                type="button"
                onClick={() => setShowSecret(!showSecret)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                {showSecret ? (
                  <EyeOff className="size-4" />
                ) : (
                  <Eye className="size-4" />
                )}
              </button>
            </div>
          </div>

          {/* Enabled toggle */}
          {isEditing && (
            <label className="flex items-center gap-3 rounded-lg border px-3 py-2.5 transition-colors hover:border-foreground/15 cursor-pointer">
              <Checkbox
                checked={enabled}
                onCheckedChange={(v) => setEnabled(v === true)}
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium">{t("enabled")}</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  {t("enabledDescription")}
                </span>
              </span>
            </label>
          )}

          {/* Callback URL hint */}
          <div className="rounded-lg bg-muted/50 px-3 py-2.5">
            <p className="text-xs font-medium text-muted-foreground">
              {t("callbackHint", { label: info.docsLabel })}
            </p>
            <code className="mt-1 block break-all text-xs font-mono text-foreground">
              {typeof window !== "undefined" ? window.location.origin : ""}
              /api/auth/callback/{provider}
            </code>
          </div>
        </div>
  <SaveError failure={saveFailure} className="pt-3" />
      </SidePanel>
  );
}
