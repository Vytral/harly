import { cookies } from "next/headers";
import Link from "next/link";
import { eq, and, isNull } from "drizzle-orm";
import type { Route } from "next";
import { getTranslations } from "next-intl/server";

import { redirectToPortalLogin } from "@/lib/portal-login-redirect";
import { candidates, db, organization, workspaceSettings } from "@harly/db";
import { PORTAL_SESSION_COOKIE, resolvePortalSession } from "@/lib/portal-auth";
import { PortalShell } from "@/features/portal/PortalShellServer";
import {
  listPortalInterviews,
  listPortalOffers,
} from "@/server/portal-applications";
import { listDocumentRequestsForPortal } from "@/features/documents/requests-data";
import { BriefcaseIcon, GlobeIcon, ArrowUpRightIcon, CaretRightIcon } from "@/components/ui/icons/phosphor";
import { PortalEmptyState } from "@/features/portal/PortalEmptyState";
import { PortalProfileCompletionCard } from "@/features/portal/PortalProfileCompletionCard";
import { getPortalProfileCompletion } from "@/features/portal/profile-completion";
import { listPortalApplications } from "@/features/portal/applications-data";
import { loadCandidateExpectations } from "@/features/portal/expectations-data";
import { candidateVisibleStageId, portalApplicationProgress } from "@/features/portal/application-progress";
import { PortalApplicationRow } from "@/features/portal/PortalApplicationRow";
import { PortalMoreTasks, PortalNextStep, type PortalNextStepData } from "@/features/portal/PortalNextStep";
import { candidateTasks, selfServiceFor } from "@/features/portal/tasks";
import { listPortalBookings } from "@/features/scheduling/portal";
import { isValidTimeZone } from "@/lib/email/interview-time";
import { interviewTypeTitle } from "@/features/interviews/shared";

export const dynamic = "force-dynamic";

export default async function PortalDashboardPage() {
  const t = await getTranslations("pages.portalDashboard.page");
  const cookieStore = await cookies();
  const token = cookieStore.get(PORTAL_SESSION_COOKIE)?.value;
  if (!token) return redirectToPortalLogin();

  const session = await resolvePortalSession(token);
  if (!session) return redirectToPortalLogin();

  const [[settings], [org], [candidate]] = await Promise.all([
    db
      .select({
        tagline: workspaceSettings.tagline,
        description: workspaceSettings.description,
        websiteUrl: workspaceSettings.websiteUrl,
        showStatus: workspaceSettings.portalShowApplicationStatus,
        showHiringTeam: workspaceSettings.portalShowHiringTeam,
      })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.organizationId, session.workspaceId))
      .limit(1),
    db
      .select({ name: organization.name, logo: organization.logo })
      .from(organization)
      .where(eq(organization.id, session.workspaceId))
      .limit(1),
    db
      .select({
        firstName: candidates.firstName,
        lastName: candidates.lastName,
        headline: candidates.headline,
        timezone: candidates.timezone,
        phone: candidates.phone,
        location: candidates.location,
        avatarUrl: candidates.avatarUrl,
        linkedinUrl: candidates.linkedinUrl,
        githubUrl: candidates.githubUrl,
        websiteUrl: candidates.websiteUrl,
      })
      .from(candidates)
      .where(and(eq(candidates.id, session.candidateId), eq(candidates.workspaceId, session.workspaceId), isNull(candidates.deletedAt)))
      .limit(1),
  ]);

  const showStages = settings?.showStatus !== false;
  const showHiringTeam = settings?.showHiringTeam === true;
  const orgName = org?.name ?? t("companyFallback");
  const applications = await listPortalApplications({
    workspaceId: session.workspaceId,
    candidateId: session.candidateId,
    withStages: showStages,
  });

  // Look for anything waiting on the candidate across every open application,
  // each kind in one query however many applications there are.
  const active = applications.filter((a) => a.status === "active" || a.status === "hired");
  const scope = {
    workspaceId: session.workspaceId,
    candidateId: session.candidateId,
    applicationIds: active.map((application) => application.id),
  };
  const [interviews, offers, requests, tInterviews, bookings] = await Promise.all([
    listPortalInterviews({ ...scope, showHiringTeam }),
    listPortalOffers(scope),
    listDocumentRequestsForPortal(scope),
    getTranslations("labels.interviews"),
    listPortalBookings(scope, scope.applicationIds),
  ]);
  const tasks = candidateTasks({
    applications: active,
    offers,
    requests,
    interviews: interviews.map((interview) => ({
      ...interview,
      title: interview.title ?? interviewTypeTitle(tInterviews, interview.type),
      selfService: selfServiceFor(interview.id, bookings),
    })),
    bookings,
    tInterviews,
    now: new Date(),
  });
  const primary = applications.find((a) => a.status === "active") ?? applications[0] ?? null;

  // Everyone the candidate has met or will meet, across open applications.
  const team = new Map<string, { name: string; image: string | null }>();
  for (const iv of interviews) {
    if (iv.status !== "canceled" && iv.interviewerName && !team.has(iv.interviewerName)) {
      team.set(iv.interviewerName, { name: iv.interviewerName, image: iv.interviewerImage });
    }
  }

  const tProgress = await getTranslations("labels.portal.applicationProgress");
  const expectation =
    primary && !tasks[0]
      ? (
          await loadCandidateExpectations(session, [primary], (row) => ({
            shown: row.offerShown,
            pending: row.offerPending,
          }))
        ).get(primary.id)
      : undefined;
  const waiting: PortalNextStepData | null = primary
    ? (() => {
        const progress = portalApplicationProgress({
          stages: primary.stages,
          currentStageId: candidateVisibleStageId({
            stages: primary.stages,
            currentStageId: primary.currentStageId,
            status: primary.status,
            offerShown: primary.offerShown,
          }),
          status: primary.status,
          showStages,
          jobClosed: primary.jobStatus !== "open",
          orgName,
        }, tProgress);
        return {
          kind: "waiting",
          expectation: expectation ? { ...expectation, now: new Date() } : null,
          headline: primary.status === "active" ? t("waitingTitle") : progress.headline,
          body:
            primary.status === "active"
              ? progress.body
              : t("waitingBody", { jobTitle: primary.jobTitle, body: progress.body }),
        };
      })()
    : null;

  const firstName = session.firstName?.trim();
  const openCount = applications.filter((a) => a.status === "active").length;

  return (
    <PortalShell>
      <div className="stagger-in space-y-6">
        <header className="pt-2">
          <h1 className="text-[28px] font-semibold tracking-tight text-near-ink sm:text-[32px]">
            {firstName ? t("greeting", { firstName }) : t("welcomeBack")}
          </h1>
          <p className="mt-1 text-[15px] text-soft-ink">
            {applications.length === 0
              ? t("subtitleEmpty", { orgName })
              : openCount > 0
                ? t("subtitleOpen", { count: openCount, orgName })
                : t("subtitleClosed", { orgName })}
          </p>
        </header>

        {tasks[0] ? (
          <PortalNextStep step={tasks[0]} orgName={orgName} />
        ) : waiting ? (
          <PortalNextStep step={waiting} orgName={orgName} />
        ) : null}
        {tasks.length > 1 ? (
          <PortalMoreTasks
            tasks={tasks.slice(1)}
            timeZone={isValidTimeZone(candidate?.timezone) ? candidate.timezone : undefined}
          />
        ) : null}

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          <section aria-labelledby="applications-title" className="min-w-0 space-y-3">
            <div className="flex items-baseline justify-between gap-3">
              <h2 id="applications-title" className="text-[17px] font-semibold text-near-ink">
                {t("applicationsHeading")}
              </h2>
              {applications.length > 4 ? (
                <Link
                  href={"/portal/applications" as Route}
                  className="inline-flex items-center gap-1 text-[13px] font-medium text-soft-ink hover:text-near-ink"
                >
                  {t("viewAll", { count: applications.length })}
                  <CaretRightIcon className="size-3.5" />
                </Link>
              ) : null}
            </div>
            {applications.length === 0 ? (
              <PortalEmptyState
                icon={BriefcaseIcon}
                title={t("emptyTitle")}
                description={t("emptyDescription", { orgName })}
                cta={{ label: t("browseRoles"), href: "/portal/jobs" as Route }}
              />
            ) : (
              <ul className="stagger-in space-y-2.5">
                {applications.slice(0, 4).map((application) => (
                  <PortalApplicationRow
                    key={application.id}
                    application={application}
                    showStages={showStages}
                    orgName={orgName}
                  />
                ))}
              </ul>
            )}
          </section>

          <aside className="space-y-4">
            {candidate ? <PortalProfileCompletionCard completion={getPortalProfileCompletion(candidate)} /> : null}

            <section className="rounded-2xl border border-hairline bg-card p-5">
              <div className="flex items-center gap-3">
                {org?.logo ? (
                  // eslint-disable-next-line @next/next/no-img-element -- workspace logo
                  <img src={org.logo} alt="" className="size-10 rounded-xl object-cover" />
                ) : (
                  <span className="grid size-10 place-items-center rounded-xl bg-card-inset text-[15px] font-semibold text-near-ink">
                    {orgName.charAt(0).toUpperCase()}
                  </span>
                )}
                <div className="min-w-0">
                  <p className="truncate text-[15px] font-semibold text-near-ink">{orgName}</p>
                  {settings?.tagline ? <p className="truncate text-[12.5px] text-soft-ink">{settings.tagline}</p> : null}
                </div>
              </div>
              {settings?.description ? (
                <p className="mt-3 line-clamp-4 text-[13.5px] leading-5 text-soft-ink">{settings.description}</p>
              ) : null}
              <div className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-[13px] font-medium">
                <Link href={"/portal/jobs" as Route} className="inline-flex items-center gap-1 text-near-ink hover:underline underline-offset-2">
                  {t("openRoles")}
                  <CaretRightIcon className="size-3.5" />
                </Link>
                {settings?.websiteUrl ? (
                  <a
                    href={settings.websiteUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-soft-ink hover:text-near-ink"
                  >
                    <GlobeIcon className="size-3.5" />
                    {t("website")}
                    <ArrowUpRightIcon className="size-3" />
                  </a>
                ) : null}
              </div>
            </section>

            {team.size > 0 ? (
              <section className="rounded-2xl border border-hairline bg-card p-5">
                <h2 className="text-[13px] font-semibold uppercase tracking-wider text-soft-ink">{t("hiringTeam")}</h2>
                <ul className="mt-3 space-y-3">
                  {[...team.values()].slice(0, 6).map((member) => (
                    <li key={member.name} className="flex items-center gap-3">
                      {member.image ? (
                        // eslint-disable-next-line @next/next/no-img-element -- workspace user avatar
                        <img src={member.image} alt="" className="size-8 rounded-full object-cover" />
                      ) : (
                        <span className="grid size-8 place-items-center rounded-full bg-card-inset text-[12px] font-semibold text-soft-ink">
                          {member.name.charAt(0).toUpperCase()}
                        </span>
                      )}
                      <div className="min-w-0">
                        <p className="truncate text-[13.5px] font-medium text-near-ink">{member.name}</p>
                        <p className="text-[12px] text-soft-ink">{t("interviewer")}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </aside>
        </div>
      </div>
    </PortalShell>
  );
}
