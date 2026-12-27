import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { DirectoryTabs, PageTitleRow } from "@/features/candidates/directory-chrome";
import { listDuplicatePairs } from "@/features/candidates/duplicate-pairs";
import { DuplicatePairsList } from "@/features/candidates/DuplicatePairsList";
import { can, requirePagePermission } from "@/features/workspaces/permissions-server";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("candidates.duplicates.title");
}

export default async function DuplicatesPage() {
  await requirePagePermission("candidates:edit");
  const [t, directory, { pairs, more }, canMerge] = await Promise.all([
    getTranslations("candidates.duplicates"),
    getTranslations("candidates.directory"),
    listDuplicatePairs(),
    can("candidates:delete"),
  ]);
  return (
    <div className="space-y-6">
      <PageTitleRow title={t("title")} description={t("description")} />
      <DirectoryTabs
        label={directory("views")}
        items={[
          { href: "/dashboard/candidates", label: directory("all"), active: false },
          { href: "/dashboard/candidates/duplicates", label: t("tab"), active: true },
        ]}
      />
      <DuplicatePairsList pairs={pairs} more={more} canMerge={canMerge} />
    </div>
  );
}
