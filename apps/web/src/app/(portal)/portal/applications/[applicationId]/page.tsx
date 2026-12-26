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
  type PortalInterview,
} from "@/server/portal-applications";
import { hasRecordedSignature } from "@/lib/esign/offer-signature-state";
import { PortalShell } from "@/features/portal/PortalShellServer";
import { PortalStageProgress } from "@/features/portal/PortalStageProgress";
import { PortalInterviewItem } from "@/features/portal/PortalInterviewItem";
import { listPortalJobStages } from "@/features/portal/applications-data";
import { asCandidateSees } from "@/features/portal/rejection-visibility";
import {
  candidateVisibleStageId,
  portalApplicationProgress,
  type PortalApplicationStatus,
} from "@/features/portal/application-progress";
import { interviewIsUpcoming } from "@/features/portal/tasks";
import { PROGRESS_PILL_TONE } from "@/features/portal/PortalApplicationRow";
import { StatusPill } from "@/components/ui/status-pill";
import { PortalOfferSignCard } from "@/features/portal/PortalOfferSignCard";
import { PortalDocumentRequestsCard } from "@/features/portal/PortalDocumentRequestsCard";
import { listDocumentRequestsForPortal } from "@/features/documents/requests-data";
import { PortalActivityTimeline, type ActivityItem } from "@/features/portal/PortalActivityTimeline";
import { CaretLeftIcon } from "@/components/ui/icons/phosphor";
import { formatShort } from "@/lib/date";
import { interviewTypeTitle } from "@/features/interviews/shared";

export const dynamic = "force-dynamic";

type PageProps = {
  params: Promise<{ applicationId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

type PortalT = Awaited<ReturnType<typeof getTranslations>>;

function synthesizeActivities(
  t: PortalT,
  typeTitle: (type: string) => string,
  app: { id: string; status: string; appliedAt: Date; updatedAt: Date },
  interviews: PortalInterview[],
): ActivityItem[] {
  const items: ActivityItem[] = [];
  items.push({
    id: `${app.id}-applied`,
    type: "applied",
    label: t("activityApplied"),
    timestamp: app.appliedAt,
  });
  for (const iv of interviews) {
    const title = iv.title ?? typeTitle(iv.type);
    items.push({
      id: `${iv.id}-sched`,
      type: "interview_scheduled",
      label: t("activityInterviewScheduled", { title }),
      timestamp: iv.bookedAt,
    });
    if (iv.completedAt) {
      items.push({
        id: `${iv.id}-done`,
        type: "interview_completed",
        label: t("activityInterviewCompleted", { title }),
        timestamp: iv.completedAt,
      });
    }
    if (iv.canceledAt) {
      items.push({
        id: `${iv.id}-canceled`,
        type: "interview_canceled",
        label: t("activityInterviewCanceled", { title }),
        timestamp: iv.canceledAt,
      });
    }
  }
  if (app.status === "hired") {
    items.push({
      id: `${app.id}-hired`,
      type: "offer",
      label: t("activityOffer"),
      timestamp: app.updatedAt,
    });
  }
  if (app.status === "rejected") {
    items.push({
      id: `${app.id}-rejected`,
      type: "rejected",
      label: t("activityRejected"),
      timestamp: app.updatedAt,
    });
  }
  return items.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());
}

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
  // The offer, whatever channel it was sent through. For DocuSeal offers
  // `?signed=pending` is set as the completed_redirect_url after the signing
  // ceremony — the webhook flips the offer status async.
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
    orgName,
  }, tProgress);
  const activities = synthesizeActivities(t, (type) => interviewTypeTitle(tInterviews, type), appRow, interviewsList);

  const signedParam = searchParamsMap["signed"];
  // Our own records cover a candidate who comes back without the parameter.
  const signedPending =
    esignOffer?.status === "sent" &&
    esignOffer.signing === "docuseal" &&
    ((Array.isArray(signedParam) ? signedParam[0] : signedParam) === "pending" ||
      (esignOffer.signatureEnvelopeRefId !== null &&
        (await hasRecordedSignature(session.workspaceId, esignOffer.signatureEnvelopeRefId))));

  // Documents the recruiter asked this candidate to upload for this application.
  const documentRequests = await listDocumentRequestsForPortal({
    workspaceId: session.workspaceId,
    candidateId: session.candidateId,
    applicationIds: [appRow.id],
  });

  const now = new Date();
  const upcomingInterviews = interviewsList.filter((i) => interviewIsUpcoming(i, now));
  const pastInterviews = interviewsList.filter((i) => !interviewIsUpcoming(i, now));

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
  const toItem = (iv: (typeof interviewsList)[number]) => ({ ...iv, title: iv.title ?? interviewTypeTitle(tInterviews, iv.type) });
  const company = orgName ?? t("companyFallback");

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

        {/* Where it stands: one status card with the plain-language summary. */}
        <section aria-labelledby="status-title" className="rounded-2xl border border-hairline bg-card p-5 sm:p-6">
          <h2 id="status-title" className="text-heading font-semibold text-near-ink">
            {progress.headline}
          </h2>
          <p className="mt-1 max-w-2xl text-body text-soft-ink">{progress.body}</p>
          <PortalStageProgress
            steps={progress.steps}
            currentIndex={progress.currentIndex}
            status={status}
            className="mt-5"
          />
        </section>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0 space-y-6">
            {esignOffer && (
              <PortalOfferSignCard
                applicationId={appRow.id}
                offer={{
                  id: esignOffer.id,
                  // The query filters status to sent/accepted/declined/expired
                  // (inArray); drizzle still infers the full enum, so narrow here.
                  status: esignOffer.status as "sent" | "accepted" | "declined" | "expired",
                  title: esignOffer.title,
                  signing: esignOffer.signing,
                  esignSubmissionId: esignOffer.esignSubmissionId,
                  expiresAt: esignOffer.expiresAt,
                  salaryAmount: esignOffer.salaryAmount,
                  currency: esignOffer.currency,
                  salaryPeriod: esignOffer.salaryPeriod,
                  equity: esignOffer.equity,
                  startDate: esignOffer.startDate,
                  notes: esignOffer.notes,
                }}
                isExpired={Boolean(esignOffer.expiresAt && esignOffer.expiresAt <= new Date())}
                signedPending={signedPending}
              />
            )}

            {documentRequests.length > 0 ? (
              <div id="documents" className="scroll-mt-24">
                <PortalDocumentRequestsCard requests={documentRequests} />
              </div>
            ) : null}

            <section aria-labelledby="interviews-title" className="space-y-3">
              <h2 id="interviews-title" className="text-[17px] font-semibold text-near-ink">
                {t("interviewsHeading")}
              </h2>
              {upcomingInterviews.length === 0 && pastInterviews.length === 0 ? (
                <p className="rounded-2xl border border-dashed border-hairline px-5 py-6 text-[13.5px] leading-5 text-soft-ink">
                  {status === "active" ? t("noUpcoming", { company }) : t("noInterviews")}
                </p>
              ) : (
                <div className="space-y-2.5">
                  {upcomingInterviews.map((iv) => (
                    <PortalInterviewItem key={iv.id} interview={toItem(iv)} orgName={company} />
                  ))}
                  {pastInterviews.length > 0 ? (
                    <>
                      {upcomingInterviews.length > 0 ? (
                        <p className="pt-2 text-[12px] font-semibold uppercase tracking-wider text-soft-ink">
                          {pastInterviews.some((iv) => iv.status === "canceled") ? t("earlierAndCanceled") : t("earlier")}
                        </p>
                      ) : null}
                      {pastInterviews.map((iv) => (
                        <PortalInterviewItem key={iv.id} interview={toItem(iv)} orgName={company} variant="past" />
                      ))}
                    </>
                  ) : null}
                </div>
              )}
            </section>
          </div>

          <aside className="space-y-4">
            <section className="rounded-2xl border border-hairline bg-card p-5">
              <h2 className="text-[13px] font-semibold uppercase tracking-wider text-soft-ink">{t("detailsHeading")}</h2>
              <dl className="mt-3 space-y-2.5 text-[13.5px]">
                <div className="flex justify-between gap-4">
                  <dt className="text-soft-ink">{t("applied")}</dt>
                  <dd className="text-right font-medium text-near-ink">{formatShort(appRow.appliedAt, locale)}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-soft-ink">{t("lastUpdate")}</dt>
                  <dd className="text-right font-medium text-near-ink">{formatShort(appRow.updatedAt, locale)}</dd>
                </div>
                {details.map((detail) => (
                  <div key={detail.label} className="flex justify-between gap-4">
                    <dt className="text-soft-ink">{detail.label}</dt>
                    <dd className="truncate text-right font-medium text-near-ink">{detail.value}</dd>
                  </div>
                ))}
              </dl>
              {appRow.jobStatus === "open" ? (
                <Link
                  href={`/portal/jobs/${appRow.jobId}` as Route}
                  className="mt-4 inline-block text-[13px] font-medium text-near-ink underline-offset-2 hover:underline"
                >
                  {t("viewJob")}
                </Link>
              ) : null}
            </section>

            {activities.length > 0 ? (
              <section className="rounded-2xl border border-hairline bg-card p-5">
                <h2 className="mb-4 text-[13px] font-semibold uppercase tracking-wider text-soft-ink">{t("latestUpdates")}</h2>
                <PortalActivityTimeline activities={activities} />
              </section>
            ) : null}

            <p className="px-1 text-[12.5px] leading-5 text-soft-ink">
              {t("questions", { company })}
            </p>
          </aside>
        </div>
      </div>
    </PortalShell>
  );
}
