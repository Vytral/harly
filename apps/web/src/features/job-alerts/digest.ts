import "server-only";

import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";

import { db, jobAlertSubscriptions, workspaceSettings } from "@harly/db";
import { isDemoMode } from "@harly/config";

import { getWorkspaceEmailSender } from "@/lib/email";
import { enqueueEmailOutbox } from "@/lib/email/outbox-processor";

import { matchesFilters, type StoredFilters } from "./matching";
import { openJobs } from "./service";

const WEEK_MS = 7 * 86_400_000;
export const DIGEST_BATCH = 200;
async function sendingWorkspaces(): Promise<string[]> {
  if (isDemoMode()) return [];
  const rows = await db
    .select({ id: workspaceSettings.organizationId })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.jobAlertsEnabled, true));
  const able = [];
  for (const { id } of rows) if (await getWorkspaceEmailSender(id)) able.push(id);
  return able;
}

/**
 * Looks at the subscriptions not looked at for a week and queues an email for
 * those with new jobs. Each one is claimed, recorded and queued in one
 * transaction: a second scheduler skips it, and a crash leaves it either
 * untouched or queued.
 *
 * A job is new when it was first published after the last look (or the
 * confirmation) and up to this run. The windows never overlap, and reopening a
 * job keeps its first publication date, so no job is announced twice.
 * `sent_job_ids` also covers a job whose date is moved while it stays open; it
 * holds open jobs only, so it cannot grow without end.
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
      const since = row.lastSentAt ?? row.confirmedAt!;
      const sent = new Set(row.sentJobIds);
      const fresh = open
        .filter((job) => {
          const published = job.publishedAt ?? job.createdAt;
          return published > since && published <= now && !sent.has(job.id) && matchesFilters(job, row.filters as StoredFilters);
        })
        .map((job) => job.id);
      await tx
        .update(jobAlertSubscriptions)
        .set({
          // The last look, whether or not there was anything to send.
          lastSentAt: now,
          // Closed and deleted jobs are forgotten: the window keeps them out.
          sentJobIds: [...row.sentJobIds.filter((id) => open.some((job) => job.id === id)), ...fresh],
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
