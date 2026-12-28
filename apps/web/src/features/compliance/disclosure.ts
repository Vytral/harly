import "server-only";

import { and, eq, isNull } from "drizzle-orm";

import { applications, candidates, db, jobs } from "@harly/db";

import { getPublicCriteria } from "@/features/evaluations/published-criteria";
import { normalizeJobApplicationConfig } from "@/features/jobs/config";

import { noticeVersionAt } from "./ai-notice";
import { getWorkspaceHiringCompliance } from "./data";

export type ReviewDisclosure = {
  /** The notice this job shows today, or null. */
  notice: { text: string; version: number } | null;
  /** The version in place when they applied, when the job showed one. */
  noticeWhenApplied: { text: string; version: number } | null;
  publicCriteria: { label: string }[];
};

/**
 * "How your application is reviewed", for one of the candidate's own
 * applications; null for anybody else's. It reads nothing about the decision,
 * so it says the same before, during and after a rejection is held.
 */
export async function getCandidateReviewDisclosure(
  principal: { workspaceId: string; candidateId: string },
  applicationId: string,
): Promise<ReviewDisclosure | null> {
  const { workspaceId, candidateId } = principal;
  const [row] = await db
    .select({ jobId: jobs.id, config: jobs.applicationConfig, appliedAt: applications.appliedAt })
    .from(applications)
    .innerJoin(jobs, and(eq(jobs.id, applications.jobId), eq(jobs.workspaceId, workspaceId), isNull(jobs.deletedAt)))
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, applications.candidateId),
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
        isNull(candidates.anonymizedAt),
      ),
    )
    .where(
      and(
        eq(applications.id, applicationId),
        eq(applications.candidateId, candidateId),
        eq(applications.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (!row) return null;

  const [compliance, publicCriteria] = await Promise.all([
    getWorkspaceHiringCompliance(workspaceId),
    getPublicCriteria(row.jobId, { workspaceId }),
  ]);
  const settings = compliance.notices.aiInHiring;
  // A job can switch the workspace notice on or off for itself.
  const override = normalizeJobApplicationConfig(row.config).compliance?.notices?.aiInHiring;
  const shown = (enabled: boolean, text: string) => (override ?? enabled) && text;
  const then = noticeVersionAt(settings, row.appliedAt);
  return {
    notice: shown(settings.enabled, settings.text)
      ? { text: settings.text, version: settings.versions?.at(-1)?.version ?? 1 }
      : null,
    noticeWhenApplied: then && shown(then.enabled, then.text) ? { text: then.text, version: then.version } : null,
    publicCriteria,
  };
}
