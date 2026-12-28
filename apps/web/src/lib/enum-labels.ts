import { useMemo } from "react";
import { SOURCE_DISPLAY_NAMES } from "@/lib/application-attribution";
import { useTranslations } from "next-intl";

/**
 * Display labels for the enum values the app stores in English or as database
 * values (employment type, workplace type, application source). Every screen
 * that shows one of them goes through these helpers, so the wording is
 * translated and consistent everywhere.
 *
 * The translator is the `labels.enums` namespace: `useEnumLabels()` in
 * components, or `enumLabels(await getTranslations("labels.enums"))` in async
 * server code.
 */
export type EnumTranslator = (key: string) => string;

export const EMPLOYMENT_TYPES = ["full_time", "part_time", "contract", "internship"] as const;
export const WORKPLACE_TYPES = ["remote", "hybrid", "onsite"] as const;

/** Sources Harly writes itself, plus the common ones people type in. */
const APPLICATION_SOURCES = [
  "public_form",
  "career_page",
  "portal",
  "api",
  "sourced",
  "csv_import",
  "ashby_import",
  "greenhouse_import",
  "join_import",
  "lever_import",
  "workable_import",
  "manual",
  "referral",
  "linkedin",
  "indeed",
  "agency",
  "direct_apply",
  "internal",
  "email",
  "event",
] as const;

function has<T extends string>(list: readonly T[], value: string): value is T {
  return (list as readonly string[]).includes(value);
}

/** "full_time" → "Full time", used only for values outside the known set. */
function humanize(value: string): string {
  const text = value.replace(/_/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function employmentTypeLabel(t: EnumTranslator, value: string): string {
  return has(EMPLOYMENT_TYPES, value) ? t(`employmentType.${value}`) : humanize(value);
}

export function workplaceTypeLabel(t: EnumTranslator, value: string): string {
  return has(WORKPLACE_TYPES, value) ? t(`workplaceType.${value}`) : humanize(value);
}

/**
 * Application source. Known sources are translated whatever case or spacing
 * they were stored with ("Referral", "linkedin", "csv_import"); other
 * machine values ("career_fair") are humanized and free text ("Company
 * website") is shown as typed.
 */
export function applicationSourceLabel(t: EnumTranslator, value: string): string {
  const key = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (has(APPLICATION_SOURCES, key)) return t(`applicationSource.${key}`);
  const brand = SOURCE_DISPLAY_NAMES[key];
  if (brand) return brand;
  return /^[a-z0-9_]+$/.test(value) ? humanize(value) : value;
}

/** Spellings of each workplace type a free-text location may already contain. */
const WORKPLACE_WORDS: Record<(typeof WORKPLACE_TYPES)[number], string[]> = {
  remote: ["remote"],
  hybrid: ["hybrid"],
  onsite: ["onsite", "on-site", "on site"],
};

/**
 * True when the location text already states the workplace type, as in
 * "Remote (Americas)" for a remote job, so the meta line does not say it twice.
 */
export function locationStatesWorkplace(
  t: EnumTranslator,
  location: string | null | undefined,
  workplaceType: string | null | undefined,
): boolean {
  if (!location || !workplaceType) return false;
  const text = location.toLowerCase();
  const words = has(WORKPLACE_TYPES, workplaceType) ? WORKPLACE_WORDS[workplaceType] : [workplaceType];
  return [...words, workplaceTypeLabel(t, workplaceType).toLowerCase()].some((w) => text.includes(w));
}

/** The workplace label, or null when there is none or the location already says it. */
export function distinctWorkplaceLabel(
  t: EnumTranslator,
  job: { location?: string | null; workplaceType?: string | null },
): string | null {
  if (!job.workplaceType || locationStatesWorkplace(t, job.location, job.workplaceType)) return null;
  return workplaceTypeLabel(t, job.workplaceType);
}

export type JobMetaInput = {
  department?: string | null;
  location?: string | null;
  workplaceType?: string | null;
  employmentType?: string | null;
};

/**
 * The parts of a job's meta line, in order: department · location · workplace ·
 * employment type. The workplace is left out when the location already says it.
 */
export function jobMetaParts(t: EnumTranslator, job: JobMetaInput): string[] {
  const parts: string[] = [];
  if (job.department) parts.push(job.department);
  if (job.location) parts.push(job.location);
  const workplace = distinctWorkplaceLabel(t, job);
  if (workplace) parts.push(workplace);
  if (job.employmentType) parts.push(employmentTypeLabel(t, job.employmentType));
  return parts;
}

/** Where a job is: its location, else its workplace type ("Remote"). */
export function jobPlaceLabel(t: EnumTranslator, job: Pick<JobMetaInput, "location" | "workplaceType">): string | null {
  if (job.location) return job.location;
  return job.workplaceType ? workplaceTypeLabel(t, job.workplaceType) : null;
}

export type EnumLabels = {
  employmentType: (value: string) => string;
  workplaceType: (value: string) => string;
  applicationSource: (value: string) => string;
  /** Workplace label unless the location already says it. */
  distinctWorkplace: (job: Pick<JobMetaInput, "location" | "workplaceType">) => string | null;
  jobMeta: (job: JobMetaInput) => string[];
  jobPlace: (job: Pick<JobMetaInput, "location" | "workplaceType">) => string | null;
};

export function enumLabels(t: EnumTranslator): EnumLabels {
  return {
    employmentType: (value) => employmentTypeLabel(t, value),
    workplaceType: (value) => workplaceTypeLabel(t, value),
    applicationSource: (value) => applicationSourceLabel(t, value),
    distinctWorkplace: (job) => distinctWorkplaceLabel(t, job),
    jobMeta: (job) => jobMetaParts(t, job),
    jobPlace: (job) => jobPlaceLabel(t, job),
  };
}

/** Enum labels for the current request or client locale. */
export function useEnumLabels(): EnumLabels {
  const t = useTranslations("labels.enums");
  return useMemo(() => enumLabels(t as unknown as EnumTranslator), [t]);
}
