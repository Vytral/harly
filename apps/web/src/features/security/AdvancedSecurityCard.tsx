"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "@/lib/notification-island/toast";

import { FormSection } from "@/components/ui/form-section";
import { useSafeTransition } from "@/components/ui/use-safe-transition";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/ui/Form";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { Switch } from "@/components/ui/switch";
import { SectionHeader } from "@/features/workspaces/settings-ui";
import { StatusPill } from "@/components/ui/status-pill";
import {
  ShieldCheckIcon,
} from "lucide-react";
import { updateAdvancedSecurityPolicyAction } from "./actions";
import { ensureSensitiveActionReauth } from "./reauth-client";

export function AdvancedSecurityCard({
  settings,
  isOwner,
}: {
  settings: {
    ipAllowlist: string[];
    allowedDomains: string[];
    riskDetectionEnabled: boolean;
    reauthMinutes: number;
    requirePasskey: boolean;
  };
  isOwner: boolean;
}) {
  const [ips, setIps] = useState(settings.ipAllowlist.join(", "));
  const [domains, setDomains] = useState(settings.allowedDomains.join(", "));
  const [risk, setRisk] = useState(settings.riskDetectionEnabled);
  const [reauthMinutes, setReauthMinutes] = useState(String(settings.reauthMinutes));
  const [requirePasskey, setRequirePasskey] = useState(settings.requirePasskey);
  const [pending, startTransition, saveFailure] = useSafeTransition();
  const router = useRouter();
  const t = useTranslations("features.security.advancedSecurityCard");
  const dirty =
    ips !== settings.ipAllowlist.join(", ") ||
    domains !== settings.allowedDomains.join(", ") ||
    risk !== settings.riskDetectionEnabled ||
    reauthMinutes !== String(settings.reauthMinutes) ||
    requirePasskey !== settings.requirePasskey;

  function discard() {
    setIps(settings.ipAllowlist.join(", "));
    setDomains(settings.allowedDomains.join(", "));
    setRisk(settings.riskDetectionEnabled);
    setReauthMinutes(String(settings.reauthMinutes));
    setRequirePasskey(settings.requirePasskey);
  }
  const tReauth = useTranslations("labels.security.reauth");

  function save() {
    startTransition(async () => {
      try {
        await ensureSensitiveActionReauth(tReauth);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t("reauthFailed"));
        return;
      }
      const result = await updateAdvancedSecurityPolicyAction({
        ipAllowlist: ips.split(",").map((value) => value.trim()).filter(Boolean),
        allowedDomains: domains.split(",").map((value) => value.trim()).filter(Boolean),
        riskDetectionEnabled: risk,
        reauthMinutes: Number(reauthMinutes),
        requirePasskey,
      });
      if (!result.ok) toast.error(result.error ?? t("updateFailed"));
      else {
        toast.success(t("updated"));
        router.refresh();
      }
    });
  }

  return (
    <FormSection
      id="access-controls"
      title={t("title")}
      header={
        <SectionHeader
          icon={ShieldCheckIcon}
          title={t("title")}
          description={t("description")}
          badge={<StatusPill tone={settings.ipAllowlist.length || settings.allowedDomains.length ? "success" : "neutral"}>{settings.ipAllowlist.length || settings.allowedDomains.length ? t("restricted") : t("open")}</StatusPill>}
        />
      }
      action={save}
      dirty={dirty}
      saving={pending}
      onDiscard={discard}
      error={saveFailure?.message}
      readOnly={!isOwner}
      className="gap-5 p-6"
      footer={{ className: "static -mx-6 -mb-6" }}
    >
      <div className="grid gap-4 md:grid-cols-2">
        <FormField label={t("allowedIps")} htmlFor="security-ips" hint={t("allowedIpsHint")}>
          <Input id="security-ips" value={ips} onChange={(event) => setIps(event.target.value)} placeholder="203.0.113.10, 10.0.0.0/8" disabled={!isOwner} />
        </FormField>
        <FormField label={t("allowedDomains")} htmlFor="security-domains" hint={t("allowedDomainsHint")}>
          <Input id="security-domains" value={domains} onChange={(event) => setDomains(event.target.value)} placeholder="acme.com, subsidiary.acme.com" disabled={!isOwner} />
        </FormField>
        <FormField label={t("reauthWindow")} htmlFor="security-reauth">
          <Input id="security-reauth" type="number" min={5} max={60} value={reauthMinutes} onChange={(event) => setReauthMinutes(event.target.value)} disabled={!isOwner} />
        </FormField>
      </div>
      <SettingRows className="-mx-6 border-t border-hairline [&>[data-slot=setting-row]]:px-6">
        <SettingRow
          title={t("suspiciousSession")}
          description={t("suspiciousSessionHint")}
          htmlFor="security-risk"
          control={<Switch id="security-risk" checked={risk} onCheckedChange={setRisk} disabled={!isOwner} />}
        />
        <SettingRow
          title={t("requirePasskey")}
          description={t("requirePasskeyHint")}
          htmlFor="security-passkey"
          control={<Switch id="security-passkey" checked={requirePasskey} onCheckedChange={setRequirePasskey} disabled={!isOwner} />}
        />
      </SettingRows>
      {isOwner ? null : <p className="text-small text-soft-ink">{t("ownersOnly")}</p>}
    </FormSection>
  );
}
