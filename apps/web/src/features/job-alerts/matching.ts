/** Which jobs a subscription is about. Pure, shared by the form and the digest. */

export type AlertFilters = { departments: string[]; locations: string[] };

/** As stored in `filters`: what the person chose, and the jobs already sent to them. */
export type StoredFilters = Partial<AlertFilters> & { sentJobIds?: string[] };

type Job = { department: string | null; location: string | null };

const fold = (value: string) => value.trim().toLocaleLowerCase();

const distinct = (values: (string | null)[]) =>
  [...new Set(values.map((value) => value?.trim()).filter((value): value is string => Boolean(value)))].sort(
    (a, b) => a.localeCompare(b),
  );

export const filterOptions = (openJobs: Job[]): AlertFilters => ({
  departments: distinct(openJobs.map((job) => job.department)),
  locations: distinct(openJobs.map((job) => job.location)),
});

/** Keeps only values that are offered: nothing typed by a visitor is stored. */
export function onlyOffered(chosen: unknown, offered: AlertFilters): AlertFilters {
  const pick = (values: unknown, allowed: string[]) =>
    Array.isArray(values) ? allowed.filter((value) => values.includes(value)).slice(0, 50) : [];
  const input = (chosen ?? {}) as StoredFilters;
  return {
    departments: pick(input.departments, offered.departments),
    locations: pick(input.locations, offered.locations),
  };
}

/** No choice in a group means any. */
export function matchesFilters(job: Job, filters: StoredFilters): boolean {
  const within = (value: string | null, chosen: string[] | undefined) =>
    !chosen?.length || (value !== null && chosen.some((item) => fold(item) === fold(value)));
  return within(job.department, filters.departments) && within(job.location, filters.locations);
}
