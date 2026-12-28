import Link from "next/link";
import type { Route } from "next";
import { and, eq } from "drizzle-orm";

import { applications, db, organization } from "@harly/db";

import { jobAlertsAvailable, openJobs } from "@/features/job-alerts/service";
import { TalentConsentCard } from "@/features/talent-consent/TalentConsentCard";
import { consentOffer, liveConsent } from "@/features/talent-consent/service";

import { definePortalSection } from "./slot";

const SUGGESTED = 3;

/** Open roles the candidate has not applied to, the same department first. */
async function suggestedJobs(workspaceId: string, candidateId: string, department: string | null) {
  const [open, applied] = await Promise.all([
    openJobs(workspaceId),
    db
      .select({ jobId: applications.jobId })
      .from(applications)
      .where(and(eq(applications.workspaceId, workspaceId), eq(applications.candidateId, candidateId))),
  ]);
  const theirs = new Set(applied.map((row) => row.jobId));
  return open
    .filter((job) => !theirs.has(job.id))
    .sort((a, b) => Number(b.department === department) - Number(a.department === department))
    .slice(0, SUGGESTED);
}

/**
 * When the process is over for the candidate: rejected, withdrawn, hired, or
 * the job no longer takes applications. It reads the masked status only, so a
 * held rejection gets exactly what an application in progress gets.
 */
export const closureSection = definePortalSection({
  id: "closure",
  region: "main",
  order: 5,
  isVisible: ({ status, application }) => status !== "active" || application.jobStatus !== "open",
  load: async ({ application, session, status }) => {
    if (status === "hired") return null;
    const { workspaceId, candidateId } = session;
    const [jobs, offer, consent, alerts, [workspace]] = await Promise.all([
      suggestedJobs(workspaceId, candidateId, application.jobDepartment),
      consentOffer(workspaceId),
      liveConsent(workspaceId, candidateId),
      jobAlertsAvailable(workspaceId),
      db.select({ slug: organization.slug }).from(organization).where(eq(organization.id, workspaceId)).limit(1),
    ]);
    return { jobs, offer, expiresAt: consent?.expiresAt.toISOString() ?? null, alerts, slug: workspace?.slug ?? "" };
  },
  Component: ({ context: { status, t, company }, data }) => {
    if (!data) {
      return (
        <section className="rounded-2xl border border-hairline bg-card p-5">
          <p className="text-body text-soft-ink">{t("closure.hired", { company })}</p>
        </section>
      );
    }
    const link = "inline-flex min-h-11 items-center text-[14px] underline underline-offset-4";
    return (
      <div className="space-y-4">
        <TalentConsentCard offer={data.offer} expiresAt={data.expiresAt} />
        {data.jobs.length > 0 || data.alerts ? (
          <section aria-labelledby="closure-roles" className="rounded-2xl border border-hairline bg-card p-5">
            <h2 id="closure-roles" className="text-heading font-semibold text-near-ink">
              {t("closure.openRoles", { company })}
            </h2>
            <ul className="mt-2 divide-y divide-hairline">
              {data.jobs.map((job) => (
                <li key={job.id}>
                  <Link className={`${link} break-words`} href={`/portal/jobs/${job.id}` as Route}>
                    {job.title}
                  </Link>
                </li>
              ))}
            </ul>
            {data.alerts ? (
              <Link className={link} href={`/board/${encodeURIComponent(data.slug)}#job-alerts` as Route}>
                {t("closure.jobAlerts")}
              </Link>
            ) : null}
          </section>
        ) : null}
        {status === "rejected" || status === "withdrawn" ? (
          <Link className={`${link} text-soft-ink`} href={"/portal/profile#privacy" as Route}>
            {t("closure.deleteData")}
          </Link>
        ) : null}
      </div>
    );
  },
});
