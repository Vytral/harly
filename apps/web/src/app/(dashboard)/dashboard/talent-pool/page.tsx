import { getPoolFacets, listOpenJobs, listPoolPage } from "@/features/pool/data";
import { PoolView } from "@/features/pool/PoolView";
import { parsePoolFilter } from "@/features/pool/url-filters";
import { listMySavedViews } from "@/features/saved-views/data";
import { can, requirePagePermission } from "@/features/workspaces/permissions-server";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.nav.talentPool");
}

type TalentPoolPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function TalentPoolPage({ searchParams }: TalentPoolPageProps) {
  await requirePagePermission("candidates:view");
  const params = await searchParams;
  const [page, facets, openJobs, savedViews, canEdit, canEmail] = await Promise.all([
    listPoolPage(parsePoolFilter(params)),
    getPoolFacets(),
    // Assigning to a job needs the job list; without jobs:view the picker is empty.
    (await can("jobs:view")) ? listOpenJobs() : Promise.resolve([]),
    listMySavedViews("pool"),
    can("candidates:edit"),
    can("collab:write"),
  ]);

  return (
    <div className="space-y-6">
      <PoolView
        page={page}
        facets={facets}
        openJobs={openJobs}
        savedViews={savedViews}
        canShare={canEdit}
        canEdit={canEdit}
        canEmail={canEmail}
      />
    </div>
  );
}
