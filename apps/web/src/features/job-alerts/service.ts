import "server-only";

import { and, count, desc, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";

import {
  auditLogs,
  candidateLinks,
  db,
  jobAlertSubscriptions,
  jobs,
  organization,
  workspaceSettings,
  type JobAlertSubscription,
} from "@harly/db";
import { isDemoMode } from "@harly/config";

import { publicJobVisibilityConditions } from "@/features/jobs/visibility";
import { getWorkspaceEmailSender } from "@/lib/email";

import { filterOptions, onlyOffered, type AlertFilters, type StoredFilters } from "./matching";

export const JOB_ALERT_LINK_PURPOSE = "job_alert" as const;
/** How long an address has to confirm before its row is deleted. */
export const PENDING_TTL_MS = 48 * 60 * 60_000;

type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * The workspace switch. It lives beside the career page config under its own
 * key, outside the builder's draft, and is off unless set.
 */
export const jobAlertsOn = () =>
  sql<boolean>`coalesce(${workspaceSettings.careerPageConfig} #>> '{jobAlerts,enabled}', 'false') = 'true'`;

export async function jobAlertsEnabled(workspaceId: string, executor: Executor = db): Promise<boolean> {
  const [row] = await executor
    .select({ on: jobAlertsOn() })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return row?.on === true;
}

/** Switched on and able to send: without a sender no one could confirm. */
export async function jobAlertsAvailable(workspaceId: string): Promise<boolean> {
  return (
    !isDemoMode() &&
    (await jobAlertsEnabled(workspaceId)) &&
    (await getWorkspaceEmailSender(workspaceId)) !== null
  );
}

export async function openJobs(workspaceId: string) {
  return db
    .select({
      id: jobs.id,
      slug: jobs.slug,
      title: jobs.title,
      department: jobs.department,
      location: jobs.location,
      publishedAt: jobs.publishedAt,
      createdAt: jobs.createdAt,
    })
    .from(jobs)
    .where(and(eq(jobs.workspaceId, workspaceId), publicJobVisibilityConditions()))
    .orderBy(desc(jobs.publishedAt), desc(jobs.createdAt));
}

export async function findSubscription(
  workspaceId: string,
  subscriptionId: string | undefined,
  executor: Executor = db,
): Promise<JobAlertSubscription | null> {
  if (!subscriptionId || !/^[0-9a-f-]{36}$/i.test(subscriptionId)) return null;
  const [row] = await executor
    .select()
    .from(jobAlertSubscriptions)
    .where(and(eq(jobAlertSubscriptions.workspaceId, workspaceId), eq(jobAlertSubscriptions.id, subscriptionId)))
    .limit(1);
  return row ?? null;
}

export async function workspaceOfAlerts(workspaceId: string) {
  const [row] = await db
    .select({ name: organization.name, slug: organization.slug })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    .limit(1);
  return row ?? null;
}

/** What identifies a subscription in the audit log: never the address. */
const trace = (workspaceId: string, subscriptionId: string, action: "confirmed" | "unsubscribed") => ({
  workspaceId,
  action: `job_alerts.${action}`,
  resourceType: "job_alert_subscription",
  resourceId: subscriptionId,
});

/** Runs in the transaction that spent the confirmation link. */
export async function confirmSubscription(
  tx: Executor,
  workspaceId: string,
  subscriptionId: string,
): Promise<boolean> {
  const [confirmed] = await tx
    .update(jobAlertSubscriptions)
    .set({ confirmedAt: new Date() })
    .where(
      and(
        eq(jobAlertSubscriptions.workspaceId, workspaceId),
        eq(jobAlertSubscriptions.id, subscriptionId),
        isNull(jobAlertSubscriptions.confirmedAt),
      ),
    )
    .returning({ id: jobAlertSubscriptions.id });
  if (confirmed) await tx.insert(auditLogs).values(trace(workspaceId, subscriptionId, "confirmed"));
  return Boolean(confirmed) || (await findSubscription(workspaceId, subscriptionId, tx)) !== null;
}

/** Choices offered to a subscriber: the open jobs' values and what they already have. */
export async function preferenceOptions(subscription: JobAlertSubscription): Promise<AlertFilters> {
  const open = filterOptions(await openJobs(subscription.workspaceId));
  const stored = subscription.filters as StoredFilters;
  const join = (a: string[], b: string[] | undefined) => [...new Set([...a, ...(b ?? [])])].sort((x, y) => x.localeCompare(y));
  return {
    departments: join(open.departments, stored.departments),
    locations: join(open.locations, stored.locations),
  };
}

export async function updateFilters(workspaceId: string, subscriptionId: string, chosen: AlertFilters): Promise<boolean> {
  const subscription = await findSubscription(workspaceId, subscriptionId);
  if (!subscription) return false;
  const filters = onlyOffered(chosen, await preferenceOptions(subscription));
  // Merged in the database, so a digest recording what it sent is not undone.
  await db
    .update(jobAlertSubscriptions)
    .set({ filters: sql`${jobAlertSubscriptions.filters} || ${JSON.stringify(filters)}::jsonb` })
    .where(and(eq(jobAlertSubscriptions.workspaceId, workspaceId), eq(jobAlertSubscriptions.id, subscriptionId)));
  return true;
}

async function removeSubscriptions(tx: Executor, workspaceId: string, ids: string[]) {
  if (ids.length === 0) return;
  await tx
    .delete(candidateLinks)
    .where(
      and(
        eq(candidateLinks.workspaceId, workspaceId),
        eq(candidateLinks.purpose, JOB_ALERT_LINK_PURPOSE),
        inArray(sql`${candidateLinks.data}->>'subscriptionId'`, ids),
      ),
    );
}

/** Deletes the address and its links. Safe to repeat. */
export async function unsubscribe(workspaceId: string, subscriptionId: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(subscriptionId)) return false;
  return db.transaction(async (tx) => {
    const [removed] = await tx
      .delete(jobAlertSubscriptions)
      .where(and(eq(jobAlertSubscriptions.workspaceId, workspaceId), eq(jobAlertSubscriptions.id, subscriptionId)))
      .returning({ id: jobAlertSubscriptions.id });
    if (!removed) return false;
    await removeSubscriptions(tx, workspaceId, [removed.id]);
    await tx.insert(auditLogs).values(trace(workspaceId, removed.id, "unsubscribed"));
    return true;
  });
}

export async function purgeUnconfirmedSubscriptions(now = new Date()): Promise<number> {
  return db.transaction(async (tx) => {
    const removed = await tx
      .delete(jobAlertSubscriptions)
      .where(
        and(
          isNull(jobAlertSubscriptions.confirmedAt),
          lt(jobAlertSubscriptions.createdAt, new Date(now.getTime() - PENDING_TTL_MS)),
        ),
      )
      .returning({ id: jobAlertSubscriptions.id, workspaceId: jobAlertSubscriptions.workspaceId });
    for (const row of removed) await removeSubscriptions(tx, row.workspaceId, [row.id]);
    return removed.length;
  });
}

export async function countSubscribers(workspaceId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(jobAlertSubscriptions)
    .where(and(eq(jobAlertSubscriptions.workspaceId, workspaceId), isNotNull(jobAlertSubscriptions.confirmedAt)));
  return row?.value ?? 0;
}
