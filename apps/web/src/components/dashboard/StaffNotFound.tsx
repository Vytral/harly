import Link from "next/link";
import { SearchX } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { OpenSearchButton } from "@/components/dashboard/OpenSearchButton";
import { Button } from "@/components/ui/button";

/**
 * A missing record and one the viewer may not open answer with this same page,
 * so an id cannot be probed. `search` needs the header's command menu.
 */
export async function StaffNotFound({ search = false }: { search?: boolean }) {
  const t = await getTranslations("pages.dashboardRoot.notFound");
  return (
    <div className="mx-auto flex min-h-[50dvh] w-full max-w-md flex-col items-center justify-center gap-5 px-4 py-12 text-center">
      <span className="flex size-12 items-center justify-center rounded-xl bg-muted text-muted-foreground">
        <SearchX className="size-5" aria-hidden="true" />
      </span>
      <div className="space-y-1.5">
        <h1 className="text-lg font-semibold text-foreground">{t("title")}</h1>
        <p className="text-sm leading-6 text-muted-foreground">{t("description")}</p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button asChild>
          <Link href="/dashboard">{t("backToDashboard")}</Link>
        </Button>
        {search ? <OpenSearchButton /> : null}
      </div>
    </div>
  );
}
