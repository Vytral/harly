import "server-only";

import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";

import { db, jobAlertSubscriptions, workspaceSettings } from "@harly/db";
import { isDemoMode } from "@harly/config";

import { getWorkspaceEmailSender } from "@/lib/email";
import { enqueueEmailOutbox } from "@/lib/email/outbox-processor";

import { matchesFilters, type StoredFilters } from "./matching";
import { jobAlertsOn, openJobs } from "./service";

const WEEK_MS = 7 * 86_400_000;
export const DIGEST_BATCH = 200;
/** Jobs listed in one email. The rest go in the next one. */
export const DIGEST_JOBS = 20;

async function sendingWorkspaces(): Promise<string[]> {
  if (isDemoMode()) return [];
  const rows = await db
    .select({ id: workspaceSettings.organizationId })
    .from(workspaceSettings)
    .where(jobAlertsOn());
  const able = [];
  for (const { id } of rows) if (await getWorkspaceEmailSender(id)) able.push(id);
  return able;
}

/**
 * Looks at the subscriptions not looked at for a week and queues an email for
 * those with jobs they have not been sent. Each one is claimed, recorded and
 * queued in one transaction: a second scheduler skips it, and a crash leaves it
 * either untouched or queued, never sent twice.
 */
export async function queueJobAlertDigests(now = new Date(), limit = DIGEST_BATCH) {
  const workspaces = await sendingWorkspaces();
  const counters = { checked: 0, queued: 0 };
  if (workspaces.length === 0) return counters;
  const due = sql`coalesce(${jobAlertSubscriptions.lastSentAt}, ${jobAlertSubscriptions.confirmedAt})`;
  const openByWorkspace = new Map<string, Awaited<ReturnType<typeof openJobs>>>();

  while (counters.checked < limit) {
    const [next] = await db
      .select({ workspaceId: jobAlertSubscriptions.workspaceId })
      .from(jobAlertSubscriptions)
      .where(
        and(
          inArray(jobAlertSubscriptions.workspaceId, workspaces),
          isNotNull(jobAlertSubscriptions.confirmedAt),
          sql`${due} <= ${new Date(now.getTime() - WEEK_MS).toISOString()}`,
        ),
      )
      .orderBy(asc(due))
      .limit(1);
    if (!next) break;
    let open = openByWorkspace.get(next.workspaceId);
    if (!open) openByWorkspace.set(next.workspaceId, (open = await openJobs(next.workspaceId)));

    const outcome = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(jobAlertSubscriptions)
        .where(
          and(
            eq(jobAlertSubscriptions.workspaceId, next.workspaceId),
            isNotNull(jobAlertSubscriptions.confirmedAt),
            sql`${due} <= ${new Date(now.getTime() - WEEK_MS).toISOString()}`,
          ),
        )
        .orderBy(asc(due))
        .limit(1)
        .for("update", { skipLocked: true });
      if (!row) return null;
      const filters = row.filters as StoredFilters;
      const sent = new Set(filters.sentJobIds);
      // New means published since the person confirmed.
      const fresh = open
        .filter(
          (job) =>
            (job.publishedAt ?? job.createdAt) > row.confirmedAt! && !sent.has(job.id) && matchesFilters(job, filters),
        )
        .slice(0, DIGEST_JOBS)
        .map((job) => job.id);
      await tx
        .update(jobAlertSubscriptions)
        .set({
          // The weekly check, whether or not there was anything to send.
          lastSentAt: now,
          ...(fresh.length
            ? { filters: sql`${jobAlertSubscriptions.filters} || ${JSON.stringify({ sentJobIds: [...sent, ...fresh] })}::jsonb` }
            : {}),
        })
        .where(eq(jobAlertSubscriptions.id, row.id));
      if (fresh.length === 0) return "quiet";
      await enqueueEmailOutbox(
        row.workspaceId,
        "job.alert.digest",
        { subscriptionId: row.id, recipientEmail: row.email, recipientLocale: row.locale, jobIds: fresh },
        `job-alert-digest:${row.id}:${now.toISOString()}`,
        undefined,
        tx as unknown as typeof db,
      );
      return "queued";
    });
    // Every due row of that workspace is held by another run.
    if (!outcome) break;
    counters.checked += 1;
    if (outcome === "queued") counters.queued += 1;
  }
  return counters;
}
