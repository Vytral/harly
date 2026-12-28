import { notFound } from "next/navigation";
import type { Metadata } from "next";

import { getCareerPageData } from "@/features/career-page/data";
import { getJobAlertForm } from "@/features/job-alerts/form-data";
import { PublicCareerPage } from "@/features/career-page/PublicCareerPage";
import { publicBoardMetadata } from "@/features/career-page/seo";
import { isPortalEnabled } from "@/lib/portal-auth";
import { SandboxBoardRibbon } from "@/features/demo/SandboxBoardRibbon";
import { getSandboxExpiry } from "@/features/demo/sandbox-access";
import { isDemoMode } from "@harly/config";
import { redirectRootWorkspaceBoard } from "@/lib/public-urls";

export const dynamic = "force-dynamic";
type Props = {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { workspaceSlug } = await params;
  const data = await getCareerPageData(workspaceSlug);
  return data ? publicBoardMetadata(data.workspace, data.config) : {};
}

export default async function BoardPage({ params, searchParams }: Props) {
  const { workspaceSlug } = await params;
  // The workspace served at the site root lives at `/`, not here.
  await redirectRootWorkspaceBoard(workspaceSlug, [], await searchParams);
  const [data, portalEnabled] = await Promise.all([
    getCareerPageData(workspaceSlug),
    isPortalEnabled(),
  ]);
  if (!data) notFound();
  const boardRoot = `/board/${workspaceSlug}`;
  const sandboxExpiry = isDemoMode() ? await getSandboxExpiry(data.workspace.id) : null;
  const jobAlerts = await getJobAlertForm(data.workspace, data.jobs);
  const page = (
    <PublicCareerPage
      workspace={data.workspace}
      jobs={data.jobs.map(({ id, slug, title, department, location, employmentType, workplaceType, salaryMin, salaryMax, currency, salaryPeriod }) => ({ id, slug, title, department, location, employmentType, workplaceType, salaryMin, salaryMax, currency, salaryPeriod }))}
      config={data.config}
      boardRoot={boardRoot}
      portalEnabled={portalEnabled}
      jobAlerts={jobAlerts}
    />
  );
  if (!sandboxExpiry) return page;
  return (
    <>
      <SandboxBoardRibbon expiresAt={sandboxExpiry} />
      {page}
    </>
  );
}
