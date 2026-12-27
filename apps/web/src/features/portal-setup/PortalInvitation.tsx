"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { useSafeRequest } from "@/components/ui/use-safe-transition";
import { toast } from "@/lib/notification-island/toast";

import { answerPortalQuestionAction } from "./actions";

/** Home, for existing workspaces and after "later". It enables nothing. */
export function PortalInvitation() {
  const t = useTranslations("features.portalSetup.invitation");
  const router = useRouter();
  const [pending, start] = useSafeRequest();

  function dismiss() {
    start(async () => {
      const result = await answerPortalQuestionAction("no");
      if (!result.ok) toast.error(result.error);
      router.refresh();
    });
  }

  return (
    <section
      aria-labelledby="portal-invitation-title"
      className="flex flex-col gap-3 rounded-xl border border-border/70 bg-muted/40 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="min-w-0">
        <h2 id="portal-invitation-title" className="text-sm font-medium text-foreground">{t("title")}</h2>
        <p className="text-pretty text-sm text-muted-foreground">{t("body")}</p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button asChild size="sm" variant="outline">
          <Link href={"/settings/portal" as Route}>{t("review")}</Link>
        </Button>
        <Button size="sm" variant="ghost" disabled={pending} onClick={dismiss}>
          {t("dismiss")}
        </Button>
      </div>
    </section>
  );
}
