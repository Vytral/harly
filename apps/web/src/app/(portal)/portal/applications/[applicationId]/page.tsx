import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import Link from "next/link";
import { eq, and, isNull } from "drizzle-orm";
import type { Route } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { enumLabels } from "@/lib/enum-labels";

import { redirectToPortalLogin } from "@/lib/portal-login-redirect";
import { applications, candidates, db, jobs, workspaceSettings } from "@harly/db";
import { PORTAL_SESSION_COOKIE, resolvePortalSession } from "@/lib/portal-auth";
import {
  getPortalApplicationOffer,
  getPortalOrganizationName,
  listPortalInterviews,
} from "@/server/portal-applications";
import { PortalShell } from "@/features/portal/PortalShellServer";
import { portalApplicationSections } from "@/features/portal/application-sections";
import { listPortalJobStages } from "@/features/portal/applications-data";
import { asCandidateSees, statusChangedAtTheCandidateSees } from "@/features/portal/rejection-visibility";
import {
  candidateVisibleStageId,
  portalApplicationProgress,
  type PortalApplicationStatus,
} from "@/features/portal/application-progress";
import { PROGRESS_PILL_TONE } from "@/features/portal/PortalApplicationRow";
import { StatusPill } from "@/components/ui/status-pill";
import { prepareSlots } from "@/lib/slots";
import { CaretLeftIcon } from "@/components/ui/icons/phosphor";

export const dynamic = "force-dynamic";

type PageProps = {
  params: Promise<{ applicationId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function ApplicationDetailPage({
  params,
  searchParams,
}: PageProps) {
  const t = await getTranslations("pages.portalApplicationDetail.page");
  const labels = enumLabels(await getTranslations("labels.enums"));
  const tInterviews = await getTranslations("labels.interviews");
  const locale = await getLocale();
  const { applicationId } = await params;
  const searchParamsMap = await searchParams;
  const cookieStore = await cookies();
  const token = cookieStore.get(PORTAL_SESSION_COOKIE)?.value;
  if (!token) return redirectToPortalLogin();

  const session = await resolvePortalSession(token);
  if (!session) return redirectToPortalLogin();

  const [storedApplication] = await db
    .select({
      id: applications.id,
      status: applications.status,
      appliedAt: applications.appliedAt,
      updatedAt: applications.updatedAt,
      jobId: applications.jobId,
      currentStageId: applications.currentStageId,
      jobTitle: jobs.title,
      jobDepartment: jobs.department,
      jobLocation: jobs.location,
      jobWorkplaceType: jobs.workplaceType,
      jobEmploymentType: jobs.employmentType,
      jobStatus: jobs.status,
    })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, applications.candidateId),
        eq(candidates.workspaceId, applications.workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .where(
      and(
        eq(applications.id, applicationId),
        eq(applications.candidateId, session.candidateId),
        eq(applications.workspaceId, session.workspaceId),
        isNull(jobs.deletedAt),
      ),
    )
    .limit(1);

  if (!storedApplication) notFound();
  const [appRow] = await asCandidateSees(session.workspaceId, [storedApplication]);
  if (!appRow) notFound();

  const [settingsRow] = await db
    .select({
      showStatus: workspaceSettings.portalShowApplicationStatus,
      showHiringTeam: workspaceSettings.portalShowHiringTeam,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, session.workspaceId))
    .limit(1);
  const showStatus = settingsRow?.showStatus !== false;

  const [stagesByJob, interviewsList, orgName] = await Promise.all([
    showStatus ? listPortalJobStages([appRow.jobId]) : Promise.resolve(new Map()),
    listPortalInterviews({
      workspaceId: session.workspaceId,
      candidateId: session.candidateId,
      applicationIds: [appRow.id],
      showHiringTeam: settingsRow?.showHiringTeam === true,
    }),
    getPortalOrganizationName(session.workspaceId),
  ]);
  const stages = stagesByJob.get(appRow.jobId) ?? [];
  const status = appRow.status as PortalApplicationStatus;
  // The offer, whatever channel it was sent through.
  const esignOffer = await getPortalApplicationOffer({
    applicationId: appRow.id,
    candidateId: session.candidateId,
    workspaceId: session.workspaceId,
  });
  // The offer step stays hidden until an offer reaches the candidate.
  const visibleStageId = candidateVisibleStageId({
    stages,
    currentStageId: appRow.currentStageId,
    status,
    offerShown: Boolean(esignOffer),
  });
  const tProgress = await getTranslations("labels.portal.applicationProgress");
  const progress = portalApplicationProgress({
    stages,
    currentStageId: visibleStageId,
    status,
    showStages: showStatus,
    jobClosed: appRow.jobStatus !== "open",
    orgName,
  }, tProgress);
  const details = [
    { label: t("team"), value: appRow.jobDepartment },
    { label: t("location"), value: appRow.jobLocation },
    {
      label: t("workplace"),
      value: appRow.jobWorkplaceType ? labels.workplaceType(appRow.jobWorkplaceType) : null,
    },
    {
      label: t("type"),
      value: appRow.jobEmploymentType ? labels.employmentType(appRow.jobEmploymentType) : null,
    },
  ].filter((detail): detail is { label: string; value: string } => Boolean(detail.value));
  const meta = details.map((detail) => detail.value);
  const company = orgName ?? t("companyFallback");
  // Each section loads its own data, all of them in parallel.
  const changed = await statusChangedAtTheCandidateSees(session.workspaceId, [appRow]);
  const sections = await prepareSlots(portalApplicationSections, {
    application: appRow,
    session: { workspaceId: session.workspaceId, candidateId: session.candidateId },
    status,
    statusChangedAt: changed.get(appRow.id)!,
    progress,
    offer: esignOffer,
    interviews: interviewsList,
    company,
    details,
    searchParams: searchParamsMap,
    now: new Date(),
    locale,
    t,
    tInterviews,
  });

  return (
    <PortalShell>
      <div className="stagger-in space-y-6">
        <Link
          href={"/portal/applications" as Route}
          className="inline-flex items-center gap-1 rounded-md text-[13px] font-medium text-soft-ink transition-colors hover:text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
        >
          <CaretLeftIcon className="size-3.5" />
          {t("backToApplications")}
        </Link>

        <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <h1 className="text-[26px] font-semibold tracking-tight text-near-ink sm:text-[30px]">{appRow.jobTitle}</h1>
            <p className="mt-1 text-[14px] text-soft-ink">
              {company}
              {meta.length > 0 ? ` · ${meta.join(" · ")}` : ""}
            </p>
          </div>
          <StatusPill tone={PROGRESS_PILL_TONE[progress.tone]}>{progress.label}</StatusPill>
        </header>

        {sections("status")}

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0 space-y-6">{sections("main")}</div>

          <aside className="space-y-4">{sections("aside")}</aside>
        </div>
      </div>
    </PortalShell>
  );
}
