"use client";

import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";

import { toast } from "@/lib/notification-island/toast";

const ERROR_CODES = [
  "denied",
  "unauthorized",
  "forbidden",
  "no_workspace",
  "invalid_state",
  "exchange_failed",
  "save_failed",
  "encryption",
] as const;

/**
 * Shows the result of "Connect with OpenRouter" from ?openrouter=connected or
 * ?openrouter_error=<code>, then removes the params from the URL.
 */
export function OpenRouterConnectFeedback() {
  const searchParams = useSearchParams();
  const t = useTranslations("features.workspaces.openRouterConnect");

  useEffect(() => {
    const connected = searchParams.get("openrouter") === "connected";
    const error = searchParams.get("openrouter_error");
    if (!connected && !error) return;

    if (connected) {
      toast.success(t("connected"));
    } else if (error) {
      const code = (ERROR_CODES as readonly string[]).includes(error) ? error : "exchange_failed";
      toast.error(t(`errors.${code}` as never));
    }

    const url = new URL(window.location.href);
    url.searchParams.delete("openrouter");
    url.searchParams.delete("openrouter_error");
    window.history.replaceState({}, "", url.toString());
  }, [searchParams, t]);

  return null;
}
