import "server-only";

import { and, eq, inArray, isNull } from "drizzle-orm";

import { ApiError } from "@harly/api";
import {
  activityEvents,
  applications,
  candidates,
  db,
  jobs,
  user,
} from "@harly/db";
import { decideMany } from "@/features/comms/decide";
import { notify } from "@/features/comms/notify";

import {
  jobsAccessibleToMember,
  loadJobAccessTargets,
} from "@/features/jobs/member-access";
import { MAX_OWNER_BULK } from "@/features/pipeline/bulk-limits";
import { logAuditEvent } from "@/lib/audit-log";
import type { PersistedDomainEvent } from "@/server/events/emit";
import { persistOwnerChangedEvent, publishRecordEvents } from "@/server/events/record-events";

import { getApplicationForApi } from "./service";

/**
 * Application owner: the recruiter accountable for an application. One
 * function behind the profile, the bulk bars, REST and MCP, so permission,
 * role scope, activity, audit and the notification never drift apart.
 */

export { MAX_OWNER_BULK };

export type AssignOwnerInput = {
  workspaceId: string;
  /** The person making the change. Needs `candidates:edit` on every job involved. */
  actorUserId: string;
  applicationIds: readonly string[];
  /** The new owner, or null to clear it. */
  ownerId: string | null;
  /** Set when a workflow step makes the change. */
  automationParentRunId?: string;
  /**
   * A rotation step: picks the owner inside the transaction, with the
   * application locked, in place of `ownerId`. Null changes nothing. It must
   * only return people who may see the application.
   */
  choose?: (
    tx: Tx,
    locked: ReadonlyArray<{ id: string; ownerId: string | null }>,
  ) => Promise<{ ownerId: string } | null>;
  /** Recorded on the activity entry, so a repeated step can find what it did. */
  effectKey?: string;
  /** Nobody is making the change, so a new owner who is also the actor is told. */
  automated?: boolean;
  /** Default true. A bulk run sends one notice itself. */
  notifyOwner?: boolean;
  /** No per-application chat notice. */
  quiet?: boolean;
  /** Writes committed with the change; sees each application and its previous owner. */
  inTransaction?: (
    tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
    changed: ReadonlyArray<{ id: string; ownerId: string | null }>,
  ) => Promise<void>;
};

export type AssignOwnerResult = {
  /** Applications whose owner actually changed. */
  changed: string[];
  /** Applications that already had this owner. */
  unchanged: string[];
};

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function assignApplicationOwners(
  input: AssignOwnerInput,
): Promise<AssignOwnerResult> {
  const ids = [...new Set(input.applicationIds)];
  if (ids.length === 0) return { changed: [], unchanged: [] };
  if (ids.length > MAX_OWNER_BULK) {
    throw ApiError.unprocessable(
      `Assign at most ${MAX_OWNER_BULK} applications at a time.`,
    );
  }

  const rows = await db
    .select({
      id: applications.id,
      candidateId: applications.candidateId,
      jobId: applications.jobId,
      ownerId: applications.ownerId,
      candidateName: candidates.firstName,
      candidateLastName: candidates.lastName,
      jobTitle: jobs.title,
    })
    .from(applications)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, applications.candidateId),
        eq(candidates.workspaceId, input.workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      jobs,
      and(
        eq(jobs.id, applications.jobId),
        eq(jobs.workspaceId, input.workspaceId),
        isNull(jobs.deletedAt),
      ),
    )
    .where(
      and(
        eq(applications.workspaceId, input.workspaceId),
        inArray(applications.id, ids),
      ),
    );

  // Unknown, trashed and out-of-scope applications answer the same way.
  const notFound = () => ApiError.notFound("Application not found.");
  if (rows.length !== ids.length) throw notFound();

  const targets = await loadJobAccessTargets(
    input.workspaceId,
    rows.map((row) => row.jobId),
  );
  const actorJobs = await jobsAccessibleToMember({
    workspaceId: input.workspaceId,
    userId: input.actorUserId,
    permission: "candidates:edit",
    targets,
  });
  if (rows.some((row) => !actorJobs.has(row.jobId))) throw notFound();

  let ownerId = input.ownerId;
  let ownerName: string | null = null;
  const nameOf = async (userId: string, database: typeof db | Tx) => {
    const [owner] = await database
      .select({ name: user.name })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    return owner?.name ?? null;
  };
  if (input.ownerId) {
    const ownerJobs = await jobsAccessibleToMember({
      workspaceId: input.workspaceId,
      userId: input.ownerId,
      permission: "candidates:view",
      targets,
    });
    if (rows.some((row) => !ownerJobs.has(row.jobId))) {
      throw ApiError.unprocessable(
        "That person cannot see every selected application, so they cannot own them.",
      );
    }
    ownerName = await nameOf(input.ownerId, db);
  }

  let changing: typeof rows = [];
  const events: PersistedDomainEvent[] = [];
  if (input.choose || rows.some((row) => row.ownerId !== input.ownerId)) {
    await db.transaction(async (tx) => {
      // Read again under a lock, so two concurrent assignments record each
      // change once and with the owner it really replaced.
      const locked = await tx
        .select({ id: applications.id, ownerId: applications.ownerId })
        .from(applications)
        .where(
          and(
            eq(applications.workspaceId, input.workspaceId),
            inArray(applications.id, ids),
          ),
        )
        .orderBy(applications.id)
        .for("update");
      if (locked.length !== ids.length) throw notFound();
      const previous = new Map(locked.map((row) => [row.id, row.ownerId]));
      if (input.choose) {
        const chosen = await input.choose(tx, locked);
        if (!chosen) return;
        ownerId = chosen.ownerId;
        ownerName = await nameOf(ownerId, tx);
      }
      changing = rows
        .filter((row) => previous.get(row.id) !== ownerId)
        .map((row) => ({ ...row, ownerId: previous.get(row.id) ?? null }));
      if (changing.length === 0) return;
      await input.inTransaction?.(tx, changing);

      await tx
        .update(applications)
        .set({ ownerId, updatedAt: new Date() })
        .where(
          and(
            eq(applications.workspaceId, input.workspaceId),
            inArray(
              applications.id,
              changing.map((row) => row.id),
            ),
          ),
        );
      for (const row of changing) {
        events.push(
          await persistOwnerChangedEvent(tx, {
            workspaceId: input.workspaceId,
            actorId: input.actorUserId,
            automationParentRunId: input.automationParentRunId,
            applicationId: row.id,
            fromOwnerId: row.ownerId,
            toOwnerId: ownerId,
          }),
        );
      }

      await tx.insert(activityEvents).values(
        changing.map((row) => ({
          workspaceId: input.workspaceId,
          actorId: input.actorUserId,
          entityType: "application" as const,
          entityId: row.id,
          type: "application.owner_changed",
          metadata: {
            applicationId: row.id,
            jobId: row.jobId,
            fromOwnerId: row.ownerId,
            toOwnerId: ownerId,
            toOwnerName: ownerName,
            ...(input.effectKey ? { effectKey: input.effectKey } : {}),
          },
        })),
      );

      // Tell the new owner, never the person assigning to themselves, and only
      // about the applications they may open.
      const actorUserId = input.automated ? null : input.actorUserId;
      if (input.notifyOwner !== false && ownerId && ownerId !== actorUserId) {
        const notice = {
          workspaceId: input.workspaceId,
          actorUserId,
          surface: "system" as const,
        };
        const about = (applicationId: string) => ({
          kind: "team" as const,
          type: "assignment" as const,
          applicationId,
          recipients: [ownerId!],
        });
        const decisions = await decideMany(
          changing.map((row) => ({ ...notice, event: about(row.id) })),
          tx,
        );
        const told = changing.filter((_, index) => decisions[index]!.team.length > 0);
        const [first] = told;
        const only = told.length === 1 ? first : undefined;
        if (first) {
          await notify(
            {
              ...notice,
              event: about(first.id),
              notificationType: "application.assigned",
              title: only
                ? `You now own ${only.candidateName} ${only.candidateLastName}`
                : `You now own ${told.length} candidates`,
              body: only ? only.jobTitle : null,
              href: only
                ? `/dashboard/candidates/${only.candidateId}?application=${only.id}`
                : "/dashboard/candidates?mine=1",
              metadata: { applicationIds: told.map((row) => row.id) },
              copy: only
                ? {
                    key: "applicationAssigned",
                    values: {
                      candidateName: `${only.candidateName} ${only.candidateLastName}`,
                      job: only.jobTitle,
                    },
                  }
                : { key: "applicationsAssigned", values: { count: told.length } },
              dedupeKey: `application-owner:${first.id}:${ownerId}:${Date.now()}`,
            },
            tx,
          );
        }
      }
    });
  }

  if (changing.length > 0) {
    await publishRecordEvents(events, {
      automationParentRunId: input.automationParentRunId,
      quiet: input.quiet,
    });
    await logAuditEvent({
      workspaceId: input.workspaceId,
      actorId: input.actorUserId,
      action: "application.owner_changed",
      resourceType: "application",
      resourceId: changing.length === 1 ? changing[0]!.id : undefined,
      metadata: {
        count: changing.length,
        toOwnerId: ownerId,
        applicationIds: changing.map((row) => row.id).slice(0, 20),
      },
    });
  }

  const changed = new Set(changing.map((row) => row.id));
  return {
    changed: [...changed],
    unchanged: rows.filter((row) => !changed.has(row.id)).map((row) => row.id),
  };
}


/** REST: set or clear one application's owner and return the application. */
export async function updateApplicationOwnerForApi(input: {
  workspaceId: string;
  applicationId: string;
  actorUserId: string;
  ownerId: string | null;
}) {
  await assignApplicationOwners({
    workspaceId: input.workspaceId,
    actorUserId: input.actorUserId,
    applicationIds: [input.applicationId],
    ownerId: input.ownerId,
  });
  return getApplicationForApi({
    workspaceId: input.workspaceId,
    applicationId: input.applicationId,
  });
}
