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
  Plus,
  Trash2,
} from "lucide-react";

import {
  registerSSOProviderAction,
  updateSSOProviderAction,
  deleteSSOProviderAction,
  requestSSODomainVerificationAction,
  verifySSODomainAction,
  type SSOProviderConfig,
  type SSORegisterInput,
} from "@/features/security/sso-actions";
import { ensureSensitiveActionReauth } from "@/features/security/reauth-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SaveError } from "@/components/ui/save-error";
import { useSafeRequest, useSafeTransition } from "@/components/ui/use-safe-transition";

type SSOProviderType = "oidc" | "saml";

export function SsoProviderDrawer({
  existingProvider,
}: {
  existingProvider?: SSOProviderConfig;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, startSave, saveFailure] = useSafeTransition();
  const [deleting, startDelete] = useSafeRequest();
  const [verifying, startVerify] = useSafeRequest();
  const [requestingVerification, startRequestVerification] = useSafeRequest();

  // Common fields
  const [providerId, setProviderId] = useState(existingProvider?.providerId ?? "");
  const [issuer, setIssuer] = useState(existingProvider?.issuer ?? "");
  const [domain, setDomain] = useState(existingProvider?.domain ?? "");
  const [providerType, setProviderType] = useState<SSOProviderType>(existingProvider?.type ?? "oidc");

  // OIDC fields
  const [oidcClientId, setOidcClientId] = useState("");
  const [oidcClientSecret, setOidcClientSecret] = useState("");
  const [showOidcSecret, setShowOidcSecret] = useState(false);

  // SAML fields
  const [samlEntryPoint, setSamlEntryPoint] = useState("");
  const [samlCert, setSamlCert] = useState("");
  const [samlAudience, setSamlAudience] = useState("");
  const [samlMetadata, setSamlMetadata] = useState("");
  const [samlPrivateKey, setSamlPrivateKey] = useState("");
  const [verificationToken, setVerificationToken] = useState("");

  const t = useTranslations("features.security.ssoProviderDrawer");
  const confirm = useConfirm();
  const tReauth = useTranslations("labels.security.reauth");
  const isEditing = Boolean(existingProvider);

  function reset() {
    setProviderId(existingProvider?.providerId ?? "");
    setIssuer(existingProvider?.issuer ?? "");
    setDomain(existingProvider?.domain ?? "");
    setProviderType(existingProvider?.type ?? "oidc");
    setOidcClientId("");
    setOidcClientSecret("");
    setShowOidcSecret(false);
    setSamlEntryPoint("");
    setSamlCert("");
    setSamlAudience("");
    setSamlMetadata("");
    setSamlPrivateKey("");
    setVerificationToken("");
  }

  const dirty =
    open &&
      (providerId !== (existingProvider?.providerId ?? "") ||
        issuer !== (existingProvider?.issuer ?? "") ||
        domain !== (existingProvider?.domain ?? "") ||
        [oidcClientId, oidcClientSecret, samlEntryPoint, samlCert, samlAudience, samlMetadata, samlPrivateKey].some(Boolean));

  function handleOpenChange(next: boolean) {
    if (!next) reset();
    setOpen(next);
  }

  function save() {
    startSave(async () => {
      // Validate common fields
      if (!providerId.trim()) {
        toast.error(t("errors.providerIdRequired"));
        return;
      }
      if (providerType === "oidc" && !issuer.trim()) {
        toast.error(t("errors.issuerRequired"));
        return;
      }
      if (!domain.trim()) {
        toast.error(t("errors.domainRequired"));
        return;
      }

      // Validate based on type
      if (providerType === "oidc") {
        if (!isEditing && (!oidcClientId.trim() || !oidcClientSecret.trim())) {
          toast.error(t("errors.oidcCredentialsRequired"));
          return;
        }
      } else {
        if (!isEditing && !samlMetadata.trim() && (!samlEntryPoint.trim() || !samlCert.trim())) {
          toast.error(t("errors.samlConfigRequired"));
          return;
        }
      }

      const input: SSORegisterInput = {
        providerId: providerId.trim(),
        issuer: issuer.trim(),
        domain: domain.trim(),
      };

      if (providerType === "oidc") {
        input.oidcConfig = {
          clientId: oidcClientId.trim(),
          clientSecret: oidcClientSecret.trim(),
        };
      } else if (!isEditing || samlMetadata.trim() || samlEntryPoint.trim() || samlCert.trim() || samlPrivateKey.trim()) {
        const origin = typeof window !== "undefined" ? window.location.origin : "";
        const spEntityId = origin;
        input.samlConfig = {
          entryPoint: samlEntryPoint.trim(),
          cert: samlCert.trim(),
          metadata: samlMetadata.trim() || undefined,
          privateKey: samlPrivateKey.trim() || undefined,
          audience: samlAudience.trim() || spEntityId,
          callbackUrl: `${origin}/api/auth/sso/saml2/sp/acs/${providerId.trim()}`,
          spMetadata: { entityID: spEntityId },
        };
      }

      try {
        if (!isEditing) await ensureSensitiveActionReauth(tReauth);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t("errors.registerFailed"));
        return;
      }
      const result = isEditing
        ? await updateSSOProviderAction({ ...input, providerId: existingProvider!.providerId })
        : await registerSSOProviderAction(input);

      if (!result.ok) {
        toast.error(result.error ?? t("errors.registerFailed"));
        return;
      }

      toast.success(isEditing ? t("toasts.updated") : t("toasts.registered"));
      handleOpenChange(false);
      router.refresh();
    });
  }

  function requestDomainVerification() {
    if (!existingProvider) return;
    startRequestVerification(async () => {
      const result = await requestSSODomainVerificationAction(existingProvider.providerId);
      if (!result.ok) {
        toast.error(result.error ?? t("errors.verificationRequestFailed"));
        return;
      }
      setVerificationToken(result.token ?? "");
      toast.success(t("toasts.dnsRecordGenerated"));
    });
  }

  function verifyDomain() {
    if (!existingProvider) return;
    startVerify(async () => {
      const result = await verifySSODomainAction(existingProvider.providerId);
      if (!result.ok) {
        toast.error(result.error ?? t("errors.verificationFailed"));
        return;
      }
      toast.success(t("toasts.domainVerified"));
      handleOpenChange(false);
      router.refresh();
    });
  }

  async function remove() {
    if (!existingProvider) return;
    const ok = await confirm({
      tone: "destructive",
      title: t("removeTitle", { domain: existingProvider.domain }),
      description: t("removeBody"),
      confirmLabel: t("remove"),
      reversible: false,
    });
    if (!ok) return;
    startDelete(async () => {
      const result = await deleteSSOProviderAction(existingProvider.providerId);
      if (!result.ok) {
        toast.error(result.error ?? t("errors.deleteFailed"));
        return;
      }
      toast.success(t("toasts.removed"));
      handleOpenChange(false);
      router.refresh();
    });
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={handleOpenChange}
      trigger={
        isEditing ? (
          <Button variant="outline" size="sm">
            {t("configure")}
          </Button>
        ) : (
          <Button variant="outline" size="sm">
            <Plus className="size-4 mr-1" />
            {t("addProvider")}
          </Button>
        )
      }
      dirty={dirty}
      busy={saving || deleting}
        title={isEditing ? t("title") : t("addTitle")}
        description={t("description")}
        className="sm:max-w-2xl"
        footer={
          isEditing ? (
            <>
              <Button
                variant="ghost"
                className="mr-auto text-destructive hover:text-destructive"
                disabled={saving || deleting}
                onClick={remove}
              >
                {deleting ? <LoaderCircleIcon className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
                {t("remove")}
              </Button>
              <Button variant="outline" disabled={saving} onClick={() => handleOpenChange(false)}>
                {t("cancel")}
              </Button>
              <Button onClick={save} disabled={saving || !providerId.trim() || !domain.trim()}>
                {saving ? <LoaderCircleIcon className="size-4 animate-spin" /> : null}
                {t("save")}
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" disabled={saving} onClick={() => handleOpenChange(false)}>
                {t("cancel")}
              </Button>
              <Button
                onClick={save}
                disabled={
                  saving ||
                  !providerId.trim() ||
                  (providerType === "oidc" && !issuer.trim()) ||
                  !domain.trim() ||
                  (providerType === "oidc" && (!oidcClientId.trim() || !oidcClientSecret.trim())) ||
                  (providerType === "saml" && !samlMetadata.trim() && (!samlEntryPoint.trim() || !samlCert.trim()))
                }
              >
                {saving ? <LoaderCircleIcon className="size-4 animate-spin" /> : null}
                {t("registerProvider")}
              </Button>
            </>
          )
        }
    >
        <div className="space-y-5">
          {/* Provider Type Tabs */}
          <Tabs value={providerType} onValueChange={(v) => setProviderType(v as SSOProviderType)}>
            <TabsList>
              <TabsTrigger value="oidc">{t("tabs.oidc")}</TabsTrigger>
              <TabsTrigger value="saml">{t("tabs.saml")}</TabsTrigger>
            </TabsList>
          </Tabs>

          {/* Provider ID */}
          <div className="space-y-2">
            <Label htmlFor="sso-provider-id">{t("providerId")}</Label>
            <Input
              id="sso-provider-id"
              value={providerId}
              onChange={(e) => setProviderId(e.target.value)}
              placeholder={t("providerIdPlaceholder")}
              autoComplete="off"
            />
            <p className="text-xs text-muted-foreground">
              {t("providerIdHint")}
            </p>
          </div>

          {/* Issuer URL */}
          <div className="space-y-2">
            <Label htmlFor="sso-issuer">{t("issuer")}</Label>
            <Input
              id="sso-issuer"
              value={issuer}
              onChange={(e) => setIssuer(e.target.value)}
              placeholder={t("issuerPlaceholder")}
              autoComplete="off"
            />
            <p className="text-xs text-muted-foreground">
              {t("issuerHint")}
            </p>
          </div>

          {/* Domain */}
          <div className="space-y-2">
            <Label htmlFor="sso-domain">{t("domain")}</Label>
            <Input
              id="sso-domain"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder={t("domainPlaceholder")}
              autoComplete="off"
            />
            <p className="text-xs text-muted-foreground">
              {t("domainHint")}
            </p>
          </div>

          {/* OIDC Configuration */}
          {providerType === "oidc" && (
            <div className="space-y-4 rounded-lg border p-4">
              <p className="text-sm font-medium">{t("oidc.title")}</p>
              <p className="text-xs text-muted-foreground">
                {t("oidc.discoveryHint")}
              </p>

              <div className="space-y-2">
                <Label htmlFor="oidc-client-id">{t("oidc.clientId")}</Label>
                <Input
                  id="oidc-client-id"
                  value={oidcClientId}
                  onChange={(e) => setOidcClientId(e.target.value)}
                  placeholder={t("oidc.clientIdPlaceholder")}
                  autoComplete="off"
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="oidc-client-secret">{t("oidc.clientSecret")}</Label>
                <div className="relative">
                  <Input
                    id="oidc-client-secret"
                    type={showOidcSecret ? "text" : "password"}
                    value={oidcClientSecret}
                    onChange={(e) => setOidcClientSecret(e.target.value)}
                    placeholder={t("oidc.clientSecretPlaceholder")}
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    onClick={() => setShowOidcSecret(!showOidcSecret)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    {showOidcSecret ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* SAML Configuration */}
          {providerType === "saml" && (
            <div className="space-y-4 rounded-lg border p-4">
              <p className="text-sm font-medium">{t("saml.title")}</p>
              <p className="text-xs text-muted-foreground">
                {t("saml.intro")}
              </p>

              <div className="space-y-2">
                <Label htmlFor="saml-metadata">{t("saml.metadata")}</Label>
                <textarea
                  id="saml-metadata"
                  value={samlMetadata}
                  onChange={(e) => setSamlMetadata(e.target.value)}
                  placeholder={t("saml.metadataPlaceholder")}
                  className="w-full rounded-md border bg-transparent px-3 py-2 text-sm font-mono placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  rows={7}
                />
                <p className="text-xs text-muted-foreground">
                  {t("saml.metadataHint")}
                </p>
              </div>

              <div className="space-y-2">
                <Label htmlFor="saml-entry-point">{t("saml.entryPoint")}</Label>
                <Input
                  id="saml-entry-point"
                  value={samlEntryPoint}
                  onChange={(e) => setSamlEntryPoint(e.target.value)}
                  placeholder={t("saml.entryPointPlaceholder")}
                  autoComplete="off"
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="saml-private-key">{t("saml.privateKey")}</Label>
                <textarea
                  id="saml-private-key"
                  value={samlPrivateKey}
                  onChange={(e) => setSamlPrivateKey(e.target.value)}
                  placeholder="-----BEGIN PRIVATE KEY-----"
                  className="w-full rounded-md border bg-transparent px-3 py-2 text-sm font-mono placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  rows={5}
                  spellCheck={false}
                />
                <p className="text-xs text-muted-foreground">
                  {t("saml.privateKeyHint")}
                </p>
              </div>

              <div className="space-y-2">
                <Label htmlFor="saml-cert">{t("saml.certificate")}</Label>
                <div className="relative">
                  <textarea
                    id="saml-cert"
                    value={samlCert}
                    onChange={(e) => setSamlCert(e.target.value)}
                    placeholder={"-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----"}
                    className="w-full rounded-md border bg-transparent px-3 py-2 text-sm font-mono placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                    rows={4}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("saml.certificateHint")}
                </p>
              </div>

              <div className="space-y-2">
                <Label htmlFor="saml-audience">{t("saml.audience")}</Label>
                <Input
                  id="saml-audience"
                  value={samlAudience}
                  onChange={(e) => setSamlAudience(e.target.value)}
                  placeholder={t("saml.audiencePlaceholder")}
                  autoComplete="off"
                />
                <p className="text-xs text-muted-foreground">
                  {t("saml.audienceHint")}
                </p>
              </div>
            </div>
          )}

          {/* Callback URL hint */}
          <div className="rounded-lg bg-muted/50 px-3 py-2.5">
            <p className="text-xs font-medium text-muted-foreground">
              {t("acsCallbackHint")}
            </p>
            <code className="mt-1 block break-all text-xs font-mono text-foreground">
              {typeof window !== "undefined" ? window.location.origin : ""}/api/auth/sso/saml2/sp/acs/{providerId || "<provider-id>"}
            </code>
          </div>

          {isEditing && (
            <div className="space-y-3 rounded-lg border p-4">
              <div>
                <p className="text-sm font-medium">{t("domainVerification.title")}</p>
                <p className="text-xs text-muted-foreground">
                  {t("domainVerification.description")}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" disabled={requestingVerification} onClick={requestDomainVerification}>
                  {requestingVerification ? <LoaderCircleIcon className="size-4 animate-spin" /> : null}
                  {t("domainVerification.getDnsRecord")}
                </Button>
                <Button size="sm" disabled={verifying} onClick={verifyDomain}>
                  {verifying ? <LoaderCircleIcon className="size-4 animate-spin" /> : null}
                  {t("domainVerification.verifyDns")}
                </Button>
              </div>
              {verificationToken && (
                <div className="rounded-md bg-muted/50 p-3 text-xs">
                  <p className="font-medium">{t("domainVerification.txtHost")}</p>
                  <code className="break-all">_better-auth-token-{existingProvider?.providerId}</code>
                  <p className="mt-2 font-medium">{t("domainVerification.txtValue")}</p>
                  <code className="break-all">{verificationToken}</code>
                </div>
              )}
            </div>
          )}

          <SaveError failure={saveFailure} />

          {/* Docs link */}
          <a
            href="https://www.better-auth.com/docs/plugins/sso"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
          >
            <ExternalLink className="size-3" />
            {t("docsLink")}
          </a>
        </div>
      </SidePanel>
  );
}
