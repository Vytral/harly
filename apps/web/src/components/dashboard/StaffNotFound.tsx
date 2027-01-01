import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { OpenSearchButton } from "@/components/dashboard/OpenSearchButton";
import { Button, buttonVariants } from "@/components/ui/button";

/**
 * A missing record and one the viewer may not open answer with this same page,
 * so an id cannot be probed. `search` needs the header's command menu.
 *
 * Without `search` this renders no client component, on purpose: a `not-found`
 * boundary travels with every prefetch of a route below it, and a client
 * reference here made a link to an editor download the whole editor. Hence the
 * inline icon and the plain anchor.
 */
export async function StaffNotFound({ search = false }: { search?: boolean }) {
  const t = await getTranslations("pages.dashboardRoot.notFound");
  return (
    <div className="mx-auto flex min-h-[50dvh] w-full max-w-md flex-col items-center justify-center gap-5 px-4 py-12 text-center">
      <span className="flex size-12 items-center justify-center rounded-xl bg-muted text-muted-foreground">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="size-5" aria-hidden="true">
          <path d="m13.5 8.5-5 5M8.5 8.5l5 5M21 21l-4.3-4.3" />
          <circle cx="11" cy="11" r="8" />
        </svg>
      </span>
      <div className="space-y-1.5">
        <h1 className="text-lg font-semibold text-foreground">{t("title")}</h1>
        <p className="text-sm leading-6 text-muted-foreground">{t("description")}</p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        {search ? (
          <>
            <Button asChild>
              <Link href="/dashboard">{t("backToDashboard")}</Link>
            </Button>
            <OpenSearchButton />
          </>
        ) : (
          // A full page load on purpose: `Link` is a client component.
          // eslint-disable-next-line @next/next/no-html-link-for-pages
          <a href="/dashboard" className={buttonVariants()}>{t("backToDashboard")}</a>
        )}
      </div>
    </div>
  );
}
