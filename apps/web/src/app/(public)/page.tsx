import type { Route } from "next";
import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getCareerPageData } from "@/features/career-page/data";
import { getJobAlertForm } from "@/features/job-alerts/form-data";
import { PublicCareerPage } from "@/features/career-page/PublicCareerPage";
import { getPublicWorkspaceSlug } from "@/lib/public-workspace";
import { isPortalEnabled } from "@/lib/portal-auth";
import { publicBoardMetadata } from "@/features/career-page/seo";
import { DemoEntryButton } from "@/features/demo/DemoEntryButton";
import { resolveSignedInRootRoute } from "@/features/onboarding/root-route";
import { BOARD_PREVIEW_PARAM } from "@/lib/public-board-urls";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const slug = await getPublicWorkspaceSlug();
  if (!slug) return {};
  const data = await getCareerPageData(slug);
  return data
    ? publicBoardMetadata(data.workspace, data.config)
    : {};
}

type HomePageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function HomePage({ searchParams }: HomePageProps) {
  // Signed-in staff belong in the app, not on the public board, unless they
  // opened the board on purpose from the app (`?preview=1`, see
  // staffBoardPreviewHref).
  const previewing = Boolean((await searchParams)[BOARD_PREVIEW_PARAM]);
  if (!previewing) {
    const signedInRoute = await resolveSignedInRootRoute();
    if (signedInRoute) redirect(signedInRoute as Route);
  }

  const slug = await getPublicWorkspaceSlug();
  if (!slug) {
    redirect("/setup" as Route);
  }

  const [data, portalEnabled] = await Promise.all([
    getCareerPageData(slug),
    isPortalEnabled(),
  ]);
  if (!data) {
    redirect("/setup" as Route);
  }

  const jobs = data.jobs.map((job) => ({
    id: job.id,
    slug: job.slug,
    title: job.title,
    department: job.department,
    location: job.location,
    employmentType: job.employmentType,
    workplaceType: job.workplaceType,
    salaryMin: job.salaryMin,
    salaryMax: job.salaryMax,
    currency: job.currency,
    salaryPeriod: job.salaryPeriod,
  }));

  const jobAlerts = await getJobAlertForm(data.workspace, data.jobs);

  // The public workspace's career site lives at the root: `/`, `/jobs/<slug>`
  // and `/apply/<slug>`. Its `/board/<slug>` URLs redirect here permanently;
  // other workspaces keep their board at `/board/<slug>`.
  return (
    <>
      <PublicCareerPage
        workspace={data.workspace}
        jobs={jobs}
        config={data.config}
        boardRoot=""
        portalEnabled={portalEnabled}
        jobAlerts={jobAlerts}
      />
      <DemoEntryButton />
    </>
  );
}
