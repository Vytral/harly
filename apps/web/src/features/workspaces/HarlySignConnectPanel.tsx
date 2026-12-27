"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "@/lib/notification-island/toast";

import {
  saveOffersRequireApprovalAction,
  saveOfferSignatureChannelAction,
} from "@/features/workspaces/esign-settings-actions";
import type { WorkspaceEsignStatus } from "@/lib/esign/config";
import { IntegrationHeader } from "@/features/workspaces/IntegrationDetailShell";
import {
  PencilIcon,
  SettingsIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useSafeToggle } from "@/components/ui/use-safe-transition";

/**
 * Harly's built-in native signing — no connection to make, so this panel is
 * purely offer-channel configuration + a link to the deeper native-sign
 * settings (OTP, remote links, evidence) at /settings/signature.
 */
export function HarlySignConnectPanel({
  status,
  canEdit,
  tileSurface,
  description,
  docusealConnected,
}: {
  status: WorkspaceEsignStatus;
  canEdit: boolean;
  tileSurface?: "light" | "dark";
  description: string;
  docusealConnected: boolean;
}) {
  const t = useTranslations("features.workspaces.harlySignConnectPanel");
  const router = useRouter();
  const [savingChannel, startSaveChannel] = useSafeToggle();

  function setChannel(channel: "email" | "esign" | "native") {
    startSaveChannel(async () => {
      const result = await saveOfferSignatureChannelAction(channel);
      if (!result.ok) {
        toast.error(result.error ?? t("updateFailed"));
        return;
      }
      toast.success(
        channel === "esign"
          ? t("docusealEnabled")
          : channel === "native"
            ? t("nativeEnabled")
            : t("emailEnabled"),
      );
      router.refresh();
    });
  }

  function setRequireApproval(required: boolean) {
    startSaveChannel(async () => {
      const result = await saveOffersRequireApprovalAction(required);
      if (!result.ok) {
        toast.error(result.error ?? t("updateFailed"));
        return;
      }
      toast.success(required ? t("approvalEnabled") : t("approvalDisabled"));
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      <IntegrationHeader
      logo={PencilIcon}
        tileSurface={tileSurface}
        name="Harly Sign"
        description={description}
        statusLabel={t("connected")}
        statusTone="success"
        action={
          <Button variant="outline" asChild>
            <Link href="/settings/signature">
              <SettingsIcon className="size-4" />
              {t("signatureSettings")}
            </Link>
          </Button>
        }
      />

      {canEdit ? (
        <Card className="space-y-4 p-5">
          <div>
            <h2 className="font-display text-base font-semibold tracking-tight">{t("offerSignatureDelivery")}</h2>
            <p className="text-sm text-muted-foreground">{t("description")}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant={status.offerSignatureChannel === "email" ? "default" : "outline"} disabled={savingChannel} onClick={() => setChannel("email")}>{t("email")}</Button>
            <Button variant={status.offerSignatureChannel === "native" ? "default" : "outline"} disabled={savingChannel} onClick={() => setChannel("native")}>{t("native")}</Button>
            <Button
              variant={status.offerSignatureChannel === "esign" ? "default" : "outline"}
              disabled={savingChannel || !docusealConnected}
              title={docusealConnected ? undefined : t("connectDocuSealFirst")}
              onClick={() => setChannel("esign")}
            >
              {docusealConnected ? "DocuSeal" : t("docusealNotConnected")}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{t("docusealEditionNote")}</p>
          <div className="space-y-2 border-t border-border/60 pt-4">
            <h3 className="text-sm font-semibold">{t("approvalTitle")}</h3>
            <p className="text-sm text-muted-foreground">{t("approvalDescription")}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant={status.offersRequireApproval ? "outline" : "default"}
                disabled={savingChannel}
                onClick={() => setRequireApproval(false)}
              >
                {t("approvalOff")}
              </Button>
              <Button
                variant={status.offersRequireApproval ? "default" : "outline"}
                disabled={savingChannel}
                onClick={() => setRequireApproval(true)}
              >
                {t("approvalOn")}
              </Button>
            </div>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
