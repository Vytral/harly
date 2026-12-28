import "server-only";

import { and, eq } from "drizzle-orm";

import { applications, db, jobs, type WebhookEndpoint } from "@harly/db";

/** NULL, or both lists empty: every job. A job passes when either list names it. */
export type WebhookFilters = { jobIds?: string[]; departments?: string[] };

export type FilterDatabase = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function normalizeFilters(filters: WebhookFilters | null | undefined): WebhookFilters | null {
  const jobIds = [...new Set((filters?.jobIds ?? []).filter((id) => UUID.test(id)))];
  const departments = [...new Set((filters?.departments ?? []).map((d) => d.trim()).filter(Boolean))];
  if (jobIds.length === 0 && departments.length === 0) return null;
  return {
    ...(jobIds.length ? { jobIds } : {}),
    ...(departments.length ? { departments } : {}),
  };
}

/** As the jobs screens group them: ignoring case and surrounding space. */
const sameDepartment = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const uuid = (value: unknown) => (typeof value === "string" && UUID.test(value) ? value : null);

/** The job or application an event's data names; both null when it names neither. */
export function jobReference(event: string, data: Json) {
  // Whatever a third party posted is not a reference to our records.
  if (event === "webhook.received") return { jobId: null, applicationId: null };
  const records = Object.values(data).filter(isObject);
  const first = (values: unknown[]) => values.map(uuid).find(Boolean) ?? null;
  return {
    jobId: first([isObject(data.job) ? data.job.id : null, data.jobId, ...records.map((r) => r.jobId)]),
    applicationId: first([
      isObject(data.application) ? data.application.id : null,
      data.applicationId,
      ...records.map((r) => r.applicationId),
    ]),
  };
}

/**
 * The job an event belongs to, for one event and however many endpoints. `none`
 * is an event about no job; `unknown` names one that can no longer be read.
 */
export function jobOfEvent(
  database: FilterDatabase,
  workspaceId: string,
  event: string,
  data: Json,
) {
  let found: Promise<"none" | "unknown" | { id: string; department: string | null }> | null = null;
  const read = async () => {
    const reference = jobReference(event, data);
    let jobId = reference.jobId;
    if (!jobId && reference.applicationId) {
      const [application] = await (database as typeof db)
        .select({ jobId: applications.jobId })
        .from(applications)
        .where(and(eq(applications.workspaceId, workspaceId), eq(applications.id, reference.applicationId)))
        .limit(1);
      if (!application) return "unknown" as const;
      jobId = application.jobId;
    }
    if (!jobId) return "none" as const;
    const [job] = await (database as typeof db)
      .select({ id: jobs.id, department: jobs.department })
      .from(jobs)
      .where(and(eq(jobs.workspaceId, workspaceId), eq(jobs.id, jobId)))
      .limit(1);
    // A job deleted since is still the job that was chosen by id.
    return job ?? { id: jobId, department: null };
  };
  return () => (found ??= read());
}

/** Whether an endpoint asked for this event. A test ping is not filtered. */
export async function endpointWants(
  endpoint: Pick<WebhookEndpoint, "events" | "filters">,
  event: string,
  job: ReturnType<typeof jobOfEvent>,
): Promise<boolean> {
  if (event === "webhook.test") return true;
  if (!(Array.isArray(endpoint.events) ? endpoint.events : []).includes(event)) return false;
  const filters = endpoint.filters;
  if (!filters?.jobIds?.length && !filters?.departments?.length) return true;
  const found = await job();
  if (found === "none") return true;
  if (found === "unknown") return false;
  return Boolean(
    filters.jobIds?.includes(found.id) ||
      (found.department &&
        filters.departments?.some((d) => sameDepartment(d, found.department!))),
  );
}
