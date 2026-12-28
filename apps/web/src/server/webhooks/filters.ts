import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import {
  applications,
  db,
  importRuns,
  jobs,
  offers,
  tasks,
  workflowRuns,
  type WebhookEndpoint,
} from "@harly/db";

import { JOB_SOURCES, type JobSource } from "./job-sources";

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

type Job = { id: string; department: string | null };
/** `none` is an event about no job; `unknown` belongs to one that cannot be told. */
type EventJobs = "none" | "unknown" | Job[];

/** The jobs an event belongs to, for one event and however many endpoints. */
export function jobOfEvent(
  database: FilterDatabase,
  workspaceId: string,
  event: string,
  data: Json,
) {
  const run = database as typeof db;
  let found: Promise<EventJobs> | null = null;
  const field = (name: string) => (isObject(data[name]) ? (data[name] as Json) : {});

  /** Job ids, "none", or "unknown" when the record the event names is gone. */
  const ids = async (): Promise<"none" | "unknown" | string[]> => {
    const source = (JOB_SOURCES as Record<string, JobSource>)[event] ?? "data";
    if (source === "none") return "none";
    if (source === "offer") {
      const offerId = uuid(field("offer").id);
      if (!offerId) return "unknown";
      const [offer] = await run
        .select({ jobId: offers.jobId })
        .from(offers)
        .where(and(eq(offers.workspaceId, workspaceId), eq(offers.id, offerId)))
        .limit(1);
      return offer ? [offer.jobId] : "unknown";
    }
    if (source === "task") {
      const taskId = uuid(field("task").id);
      if (!taskId) return "unknown";
      const [task] = await run
        .select({ jobId: tasks.jobId, applicationId: tasks.applicationId })
        .from(tasks)
        .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, taskId)))
        .limit(1);
      if (!task) return "unknown";
      if (task.jobId) return [task.jobId];
      return task.applicationId ? ofApplication(task.applicationId) : "none";
    }
    if (source === "import") {
      const named = (Array.isArray(data.jobIds) ? data.jobIds : []).map(uuid).filter((id): id is string => Boolean(id));
      if (named.length) return named;
      const runId = uuid(data.runId);
      if (!runId) return "unknown";
      const [imported] = await run
        .select({ mapping: importRuns.mapping })
        .from(importRuns)
        .where(and(eq(importRuns.workspaceId, workspaceId), eq(importRuns.id, runId)))
        .limit(1);
      const jobId = uuid((imported?.mapping as { jobId?: unknown } | undefined)?.jobId);
      return jobId ? [jobId] : "unknown";
    }
    if (source === "run") {
      // A circuit opens on the automation as a whole, not on a run.
      if (data.runId === undefined) return "none";
      const runId = uuid(data.runId);
      if (!runId) return "unknown";
      const [workflowRun] = await run
        .select({ applicationId: workflowRuns.applicationId, payload: workflowRuns.triggerPayload })
        .from(workflowRuns)
        .where(and(eq(workflowRuns.workspaceId, workspaceId), eq(workflowRuns.id, runId)))
        .limit(1);
      if (!workflowRun) return "unknown";
      const reference = jobReference(event, (workflowRun.payload ?? {}) as Json);
      if (reference.jobId) return [reference.jobId];
      const applicationId = workflowRun.applicationId ?? reference.applicationId;
      return applicationId ? ofApplication(applicationId) : "none";
    }
    const reference = jobReference(event, data);
    if (reference.jobId) return [reference.jobId];
    return reference.applicationId ? ofApplication(reference.applicationId) : "none";
  };

  const ofApplication = async (applicationId: string): Promise<"unknown" | string[]> => {
    const [application] = await run
      .select({ jobId: applications.jobId })
      .from(applications)
      .where(and(eq(applications.workspaceId, workspaceId), eq(applications.id, applicationId)))
      .limit(1);
    return application ? [application.jobId] : "unknown";
  };

  const read = async (): Promise<EventJobs> => {
    const named = await ids();
    if (typeof named === "string") return named;
    const rows = await run
      .select({ id: jobs.id, department: jobs.department })
      .from(jobs)
      .where(and(eq(jobs.workspaceId, workspaceId), inArray(jobs.id, named)));
    // A job deleted since is still the job that was chosen by id.
    return named.map((id) => rows.find((row) => row.id === id) ?? { id, department: null });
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
  return found.some(
    (job) =>
      filters.jobIds?.includes(job.id) ||
      (job.department && filters.departments?.some((d) => sameDepartment(d, job.department!))),
  );
}
