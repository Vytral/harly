import "server-only";

import { getLocale } from "@/i18n/server";
import type { CandidateRow } from "@/features/candidates/CandidatesTable";
import type { CandidateDirectoryRow } from "@/features/candidates/data";
import { candidateAvatarFallbackSrcs } from "@/lib/candidate-avatar";
import { formatRelative, formatShort } from "@/lib/date";
import { getWorkspaceGravatarEnabled } from "@/lib/gravatar";

function appliedLabel(value: Date, locale: string) {
  const days = Math.abs(Date.now() - value.getTime()) / 86_400_000;
  return days < 30 ? formatRelative(value, locale) : formatShort(value, locale);
}

/** Directory rows as the table shows them, dates formatted on the server. */
export async function toCandidateRows(
  rows: CandidateDirectoryRow[],
  workspaceId: string,
): Promise<CandidateRow[]> {
  const [locale, gravatarEnabled] = await Promise.all([
    getLocale(),
    getWorkspaceGravatarEnabled(workspaceId),
  ]);
  return rows.map((candidate) => {
    const application = candidate.latestApplication;
    const applied = application?.appliedAt ?? null;
    return {
      id: candidate.id,
      fullName: candidate.fullName,
      email: candidate.email,
      phone: candidate.phone,
      avatarUrl: candidate.avatarUrl,
      avatarFallbackSrcs: candidateAvatarFallbackSrcs(candidate.email, candidate.githubUrl, { gravatarEnabled }),
      inPool: candidate.inPool,
      hasOpenPrivacyRequest: candidate.hasOpenPrivacyRequest,
      isReferred: candidate.isReferred,
      isFeaturedReferral: candidate.isFeaturedReferral,
      location: candidate.location,
      role: application?.jobTitle ?? null,
      department: application?.department ?? null,
      stage: application?.currentStageName ?? null,
      status: application?.status ?? null,
      source: application?.source ?? null,
      tags: candidate.tags,
      appliedAt: applied ? applied.getTime() : null,
      appliedLabel: applied ? appliedLabel(applied, locale) : null,
      applicationId: application?.applicationId ?? null,
      ownerId: application?.ownerId ?? null,
      ownerName: application?.ownerName ?? null,
      overSla: application?.overSla ?? false,
      applications: candidate.applications,
      updatedAt: candidate.updatedAt.getTime(),
    };
  });
}
