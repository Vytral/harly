import "server-only";

import { and, asc, eq } from "drizzle-orm";

import { applications, bulkOperationItems, db, jobs, user, type BulkOperation } from "@harly/db";

import { notify, notifyMany } from "@/features/comms/notify";

import { inOperation, itemCounts, paramsOf } from "./items";

/**
 * What a finished run tells people inside Harly, once: the person who started
 * it, the team of each job it changed, and a new owner. Webhooks and
 * automations still hear about every person as the run goes.
 */
export async function sendNotices(operation: BulkOperation): Promise<void> {
  const creator = operation.createdById;
  if (!creator) return;
  const { workspaceId, id } = operation;
  const params = paramsOf(operation);
  const counts = await itemCounts(operation);
  const base = { workspaceId, surface: "system" as const };

  await notify({
    ...base,
    actorUserId: null,
    event: { kind: "team", type: "operations", recipients: [creator], ownRecord: true },
    notificationType: "bulk.completed",
    href: `/dashboard/candidates?bulk=${id}`,
    copy: {
      key: "bulkFinished",
      values: { done: counts.done, total: operation.total },
    },
    dedupeKey: `bulk:${id}`,
  });

  if (counts.done === 0) return;
  const changed = () =>
    db
      .selectDistinctOn([applications.jobId], {
        applicationId: applications.id,
        candidateId: applications.candidateId,
        jobId: applications.jobId,
        jobTitle: jobs.title,
      })
      .from(bulkOperationItems)
      .innerJoin(applications, eq(applications.id, bulkOperationItems.applicationId))
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .where(and(inOperation(operation), eq(bulkOperationItems.status, "done")))
      .orderBy(asc(applications.jobId), asc(applications.id));

  if (params.action === "move" || params.action === "reject" || params.action === "undo") {
    const [actor] = await db.select({ name: user.name }).from(user).where(eq(user.id, creator));
    await notifyMany(
      (await changed()).map((row) => ({
        ...base,
        actorUserId: creator,
        event: {
          kind: "team" as const,
          type: "application.progress" as const,
          applicationId: row.applicationId,
          candidateId: row.candidateId,
          jobId: row.jobId,
          audience: { admins: true },
        },
        notificationType: "application.stage_changed",
        href: `/dashboard/pipeline?jobId=${row.jobId}`,
        copy: {
          key: "bulkApplicationsUpdated",
          values: { actorName: actor?.name ?? "", jobTitle: row.jobTitle },
        },
        // Shared by every job: a member hears once per run.
        dedupeKey: `bulk-team:${id}`,
      })),
    );
    return;
  }

  if (params.action === "owner" && params.ownerId && params.ownerId !== creator) {
    const [first] = await changed();
    if (!first) return;
    await notify({
      ...base,
      actorUserId: creator,
      event: {
        kind: "team",
        type: "assignment",
        applicationId: first.applicationId,
        recipients: [params.ownerId],
      },
      notificationType: "application.assigned",
      href: "/dashboard/candidates?mine=1",
      copy: { key: "applicationsAssigned", values: { count: counts.done } },
      dedupeKey: `bulk-owner:${id}`,
    });
  }
}
