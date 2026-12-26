import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { eq, and, inArray, isNull } from "drizzle-orm";
import type { Route } from "next";
import { getTranslations } from "next-intl/server";
import { enumLabels } from "@/lib/enum-labels";

import { redirectToPortalLogin } from "@/lib/portal-login-redirect";
import {
  applications,
  candidates,
  db,
  jobs,
  workspaceSettings,
} from "@harly/db";
import { PORTAL_SESSION_COOKIE, resolvePortalSession } from "@/lib/portal-auth";
import { PortalShell } from "@/features/portal/PortalShellServer";
import { asCandidateSees } from "@/features/portal/rejection-visibility";
import { JobApplyForm } from "@/features/portal/JobApplyForm";
import { normalizeJobApplicationConfig } from "@/features/jobs/config";
import { publicJobVisibilityConditions } from "@/features/jobs/visibility";
import { resolveApplicationConsentText } from "@/features/applications/consent";
import { RichBody } from "@/features/career-page/RichBody";
import {
  MapPinIcon,
  CurrencyDollarIcon,
} from "@/components/ui/icons/phosphor";

export const dynamic = "force-dynamic";

type PageProps = {
  params: Promise<{ jobId: string }>;
};

type PortalT = Awaited<ReturnType<typeof getTranslations>>;

function formatSalary(
  t: PortalT,
  min: number | null,
  max: number | null,
  currency: string | null,
  period: string | null,
): string | null {
  if (!min && !max) return null;
  const cur = currency ?? "USD";
  const fmt = (v: number) =>
    v >= 1000
      ? t("salary.thousandAmount", { currency: cur, value: Math.round(v / 1000) })
      : t("salary.amount", { currency: cur, value: v });
  const suffix = t(
    period === "monthly"
      ? "salary.perMonth"
      : period === "hourly"
        ? "salary.perHour"
        : "salary.perYear",
  );
  if (min && max) return t("salary.range", { min: fmt(min), max: fmt(max), period: suffix });
  if (min) return t("salary.from", { amount: fmt(min), period: suffix });
  return t("salary.upTo", { amount: fmt(max!), period: suffix });
}

export default async function JobDetailPage({ params }: PageProps) {
  const t = await getTranslations("pages.portalJobDetail.page");
  const labels = enumLabels(await getTranslations("labels.enums"));
  const { jobId } = await params;
  const cookieStore = await cookies();
  const token = cookieStore.get(PORTAL_SESSION_COOKIE)?.value;
  if (!token) return redirectToPortalLogin();

  const session = await resolvePortalSession(token);
  if (!session) return redirectToPortalLogin();

  const [job] = await db
    .select({
      id: jobs.id,
      applicationConfig: jobs.applicationConfig,
      title: jobs.title,
      description: jobs.description,
      department: jobs.department,
      location: jobs.location,
      workplaceType: jobs.workplaceType,
      employmentType: jobs.employmentType,
      salaryMin: jobs.salaryMin,
      salaryMax: jobs.salaryMax,
      currency: jobs.currency,
      salaryPeriod: jobs.salaryPeriod,
    })
    .from(jobs)
    .where(
      and(
        eq(jobs.id, jobId),
        eq(jobs.workspaceId, session.workspaceId),
        publicJobVisibilityConditions(),
      ),
    )
    .limit(1);

  if (!job) redirect("/portal/jobs" as Route);

  // The same privacy text the hosted form shows and records.
  const [legal] = await db
    .select({
      legalConfigured: workspaceSettings.legalConfigured,
      consentCheckboxText: workspaceSettings.consentCheckboxText,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, session.workspaceId))
    .limit(1);

  const existingApplications = await db
    .select({
      id: applications.id,
      status: applications.status,
      currentStageId: applications.currentStageId,
      appliedAt: applications.appliedAt,
      updatedAt: applications.updatedAt,
    })
    .from(applications)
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
        eq(applications.candidateId, session.candidateId),
        eq(applications.jobId, jobId),
        eq(applications.workspaceId, session.workspaceId),
        inArray(applications.status, ["active", "hired", "rejected"]),
      ),
    );
  const existingApp = (await asCandidateSees(session.workspaceId, existingApplications)).find(
    (application) => application.status !== "rejected",
  );

  const applicationConfig = normalizeJobApplicationConfig(job.applicationConfig);
  const questions = applicationConfig.questions.map(
    (question) => ({
      id: question.id,
      key: question.id,
      label: question.label,
      type: question.type,
      required: question.required,
      minLength: question.minLength ?? null,
      placeholder: question.placeholder ?? null,
      options: question.options ?? [],
      description: question.description ?? null,
      optionDescriptions: question.optionDescriptions ?? [],
      agreeLabel: question.agreeLabel ?? null,
      disagreeLabel: question.disagreeLabel ?? null,
    }),
  );

  const salary = formatSalary(t, job.salaryMin, job.salaryMax, job.currency, job.salaryPeriod);

  return (
    <PortalShell>
      <div className="mx-auto max-w-2xl space-y-6">
        <Link
          href="/portal/jobs"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <svg className="size-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18" />
          </svg>
          {t("backToJobs")}
        </Link>

        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            {job.title}
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
            {job.department && <span>{job.department}</span>}
            {job.location && (
              <span className="flex items-center gap-1">
                <MapPinIcon className="size-3.5" />
                {job.location}
              </span>
            )}
            {job.workplaceType && (
              <span>{labels.workplaceType(job.workplaceType)}</span>
            )}
            {job.employmentType && (
              <span>{labels.employmentType(job.employmentType)}</span>
            )}
            {salary && (
              <span className="flex items-center gap-1">
                <CurrencyDollarIcon className="size-3.5" />
                {salary}
              </span>
            )}
          </div>
        </div>

        {job.description && (
          <div className="rounded-xl border border-border bg-card p-5">
            <h2 className="mb-2 text-sm font-semibold text-foreground">{t("aboutRole")}</h2>
            <RichBody html={job.description} className="prose prose-sm max-w-none text-muted-foreground" />
          </div>
        )}

        {existingApp ? (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-5 text-center dark:border-emerald-800 dark:bg-emerald-950/30">
            <p className="text-sm font-medium text-emerald-700 dark:text-emerald-400">
              {t("alreadyApplied")}
            </p>
            <Link
              href={`/portal/applications/${existingApp.id}` as Route}
              className="mt-2 inline-flex items-center gap-1.5 text-sm font-medium text-emerald-700 underline-offset-2 hover:underline dark:text-emerald-400"
            >
              {t("viewApplication")}
            </Link>
          </div>
        ) : (
          <JobApplyForm
            jobId={job.id}
            questions={questions}
            resumeVisibility={applicationConfig.sections.profile.resume.visibility}
            legalConfigured={legal?.legalConfigured === true}
            consentText={resolveApplicationConsentText({
              legalConfigured: legal?.legalConfigured,
              consentCheckboxText: legal?.consentCheckboxText,
            })}
          />
        )}
      </div>
    </PortalShell>
  );
}
