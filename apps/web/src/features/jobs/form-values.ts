import type { Job } from "@harly/db";

import { EVALUATION_MODES, type EvaluationMode } from "@/lib/evaluation/mode";

import {
  normalizeJobApplicationConfig,
  parseJobContentSections,
  parseKeywords,
  parseOfficePhotos,
  type JobBoardConfig,
  type JobContentSection,
} from "./config";
import {
  JOB_SALARY_PERIODS,
  type JobFormValues,
  type JobSalaryPeriod,
} from "./validation";

export function legacyAwareSections(job: Pick<Job, "contentSections" | "requirements" | "benefits">): JobContentSection[] {
  const existing = parseJobContentSections(job.contentSections);
  if (existing.length > 0) return existing;
  // updateJob() nulls the legacy columns, so fold them into sections first
  // (the edit form does the same) or the text would be lost on save.
  const migrated: JobContentSection[] = [];
  if (job.requirements) migrated.push({ id: "migrated-req", title: "Requirements", body: job.requirements });
  if (job.benefits) migrated.push({ id: "migrated-ben", title: "Benefits", body: job.benefits });
  return migrated;
}

/** Current persisted job as the full value set `updateJob` rewrites. */
export function jobToFormValues(job: Job): JobFormValues {
  return {
    title: job.title,
    visibility: job.visibility,
    slug: job.slug,
    department: job.department ?? undefined,
    sector: job.sector ?? undefined,
    location: job.location ?? undefined,
    employmentType: job.employmentType,
    workplaceType: job.workplaceType,
    experienceLevel: job.experienceLevel ?? undefined,
    education: job.education ?? undefined,
    evaluationMode: (EVALUATION_MODES as readonly string[]).includes(job.evaluationMode)
      ? (job.evaluationMode as EvaluationMode)
      : "balanced",
    keywords: parseKeywords(job.keywords),
    description: job.description,
    contentSections: legacyAwareSections(job),
    salaryMin: job.salaryMin ?? undefined,
    salaryMax: job.salaryMax ?? undefined,
    currency: job.currency ?? undefined,
    salaryPeriod: (JOB_SALARY_PERIODS as readonly string[]).includes(job.salaryPeriod ?? "")
      ? (job.salaryPeriod as JobSalaryPeriod)
      : undefined,
    openings: job.openings,
    officeAddress: job.officeAddress ?? undefined,
    jobLocationCountry: job.jobLocationCountry ?? undefined,
    jobLocationRegion: job.jobLocationRegion ?? undefined,
    remoteEligibleCountries: Array.isArray(job.remoteEligibleCountries)
      ? (job.remoteEligibleCountries as unknown[]).filter((c): c is string => typeof c === "string")
      : [],
    validThrough: job.validThrough ?? undefined,
    officePhotos: parseOfficePhotos(job.officePhotos),
    applicationConfig: normalizeJobApplicationConfig(job.applicationConfig),
    boardConfig: (job.boardConfig ?? {}) as JobBoardConfig,
  };
}
