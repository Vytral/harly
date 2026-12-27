import "server-only";

import { and, desc, eq, isNull } from "drizzle-orm";

import { candidateFiles, candidates, db } from "@harly/db";
import { resumeKeyFromUrl } from "@/lib/resume/storage-key";
import { isWorkspaceStorageKey } from "@/lib/storage-validation";

import type { PortalPrincipal } from "./messages";

/**
 * The candidate's own latest resume: never a file the team added, nor another
 * kind of upload, nor one stored where this workspace cannot verify it.
 */
export async function findOwnResumeFile({ workspaceId, candidateId }: PortalPrincipal) {
  const files = await db
    .select({
      id: candidateFiles.id,
      fileName: candidateFiles.fileName,
      fileUrl: candidateFiles.fileUrl,
      uploadedAt: candidateFiles.createdAt,
    })
    .from(candidateFiles)
    .where(
      and(
        eq(candidateFiles.workspaceId, workspaceId),
        eq(candidateFiles.candidateId, candidateId),
        isNull(candidateFiles.uploadedById),
      ),
    )
    .orderBy(desc(candidateFiles.createdAt))
    .limit(20);
  for (const file of files) {
    const key = resumeKeyFromUrl(file.fileUrl);
    if (key && isWorkspaceStorageKey(workspaceId, key, "resumes")) {
      return { id: file.id, fileName: file.fileName, uploadedAt: file.uploadedAt, key };
    }
  }
  return null;
}

/** What the form starts with. Never an answer, a consent or anything voluntary. */
export async function readApplyProfile(principal: PortalPrincipal) {
  const [candidate] = await db
    .select()
    .from(candidates)
    .where(
      and(
        eq(candidates.id, principal.candidateId),
        eq(candidates.workspaceId, principal.workspaceId),
        isNull(candidates.deletedAt),
        isNull(candidates.anonymizedAt),
      ),
    )
    .limit(1);
  if (!candidate) return null;
  const resume = await findOwnResumeFile(principal);
  return {
    candidateId: candidate.id,
    fields: {
      firstName: candidate.firstName,
      lastName: candidate.lastName,
      email: candidate.email,
      phone: candidate.phone ?? "",
      address: candidate.address ?? candidate.location ?? "",
      headline: candidate.headline ?? "",
      linkedinUrl: candidate.linkedinUrl ?? "",
      githubUrl: candidate.githubUrl ?? "",
      websiteUrl: candidate.websiteUrl ?? "",
    },
    education: (candidate.educationEntries ?? []).map((entry) => ({
      id: entry.id,
      school: entry.school,
      degree: entry.degree ?? undefined,
      field: entry.field ?? undefined,
      startDate: entry.startDate ?? undefined,
      endDate: entry.endDate ?? undefined,
      description: entry.description ?? undefined,
    })),
    experience: (candidate.experienceEntries ?? []).map((entry) => ({
      id: entry.id,
      company: entry.company,
      title: entry.title,
      startDate: entry.startDate ?? undefined,
      endDate: entry.endDate ?? undefined,
      current: entry.current ?? false,
      location: entry.location ?? undefined,
      description: entry.description ?? undefined,
    })),
    hasPhoto: Boolean(candidate.avatarUrl),
    resume: resume ? { id: resume.id, fileName: resume.fileName, uploadedAt: resume.uploadedAt } : null,
  };
}

export type ApplyProfile = NonNullable<Awaited<ReturnType<typeof readApplyProfile>>>;
