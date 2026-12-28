"use client";

import { useTranslations } from "next-intl";

import { useConfirm } from "@/components/ui/confirm-dialog";

export type DisconnectTarget =
  | "captcha"
  | "discord"
  | "docuseal"
  | "googleCalendar"
  | "jitsi"
  | "microsoft"
  | "slack"
  | "teams"
  | "telegram"
  | "zoom";

/** Asks before an integration is disconnected, saying what stops working. */
export function useConfirmDisconnect() {
  const confirm = useConfirm();
  const t = useTranslations("features.workspaces.disconnectConfirm");
  return (target: DisconnectTarget) =>
    confirm({
      tone: "warning",
      title: t(`${target}.title`),
      description: t(`${target}.body`),
      confirmLabel: t("confirm"),
    });
}
