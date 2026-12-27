"use client";

import { startTransition, useEffect } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { AlertTriangle } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";

/**
 * The one route-level error boundary body. Used by every `error.tsx` so that a
 * failed section reads the same everywhere: a calm sentence, a retry, a way
 * home, and a short reference the user can quote to support.
 *
 * Retry asks the server again and then `reset`s the segment (`reset` alone only
 * re-renders what already failed). It does not reload the page, so state held
 * above the segment (the sidebar, the workspace) survives.
 */
export function RouteError({
  error,
  reset,
  title,
  message,
  homeHref = "/dashboard",
  homeLabel,
}: {
  error: Error & { digest?: string };
  reset: () => void;
  title?: string;
  message?: string;
  /** Pass null where there is no dashboard to go back to. */
  homeHref?: Route | null;
  homeLabel?: string;
}) {
  const t = useTranslations("ui.routeError");
  const router = useRouter();

  function retry() {
    startTransition(() => {
      router.refresh();
      reset();
    });
  }

  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div
      role="alert"
      className="mx-auto flex min-h-[50dvh] w-full max-w-md flex-col items-center justify-center gap-5 px-4 py-12 text-center"
    >
      <span className="flex size-12 items-center justify-center rounded-xl bg-muted text-muted-foreground">
        <AlertTriangle className="size-5" aria-hidden="true" />
      </span>

      <div className="space-y-1.5">
        <h1 className="text-lg font-semibold text-foreground">{title ?? t("title")}</h1>
        <p className="text-sm leading-6 text-muted-foreground">{message ?? t("message")}</p>
        {error.digest ? (
          <p className="pt-1 text-xs text-muted-foreground">
            {t.rich("errorReference", {
              digest: error.digest,
              code: (chunks) => (
                <code className="font-mono text-foreground/80">{chunks}</code>
              ),
            })}
          </p>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button onClick={retry}>{t("tryAgain")}</Button>
        {homeHref !== null ? (
          <Button asChild variant="ghost">
            <Link href={homeHref}>{homeLabel ?? t("backToDashboard")}</Link>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
