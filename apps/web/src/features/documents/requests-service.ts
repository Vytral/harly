import "server-only";

import { and, asc, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";

import {
  activityEvents,
  applications,
  candidates,
  db,
  documentRequestPackages,
  documentRequests,
  jobHiringTeam,
  member as authMembers,
} from "@harly/db";
import { notify } from "@/features/comms/notify";

import { createLocalizedPortalNotification } from "@/features/portal/notify";
import { persistDomainEvent } from "@/server/events/emit";
import {
  REQUEST_REMINDER_INTERVAL_HOURS,
  REQUEST_REMINDER_LEAD_HOURS,
  REQUEST_REMINDER_OVERDUE_DAYS,
  requestStatusesBefore,
  selectRequestReminder,
} from "./requests-shared";

type DatabaseTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type WorkflowDocumentRequestItem = {
  title: string;
  instructions?: string;
};

export type WorkflowDocumentRequestResult =
  | {
      ok: true;
      applicationId: string;
      candidateId: string;
      packageId: string;
      requestIds: string[];
      reused: boolean;
    }
  | { ok: false; error: string };

/**
 * Session-free domain operation used by the workflow adapter. The caller has
 * already checked the actor permission; this module owns tenant validation,
 * idempotency and the candidate-facing notification.
 */
export async function createDocumentRequestsForWorkflow(input: {
  database?: typeof db;
  workspaceId: string;
  actorUserId: string;
  applicationId: string;
  items: WorkflowDocumentRequestItem[];
  dueAt?: Date | null;
  effectKey: string;
}): Promise<WorkflowDocumentRequestResult> {
  const database = input.database ?? db;
  return database.transaction(async (tx) => {
    const [application] = await tx
      .select({ id: applications.id, candidateId: applications.candidateId })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, input.workspaceId),
          eq(applications.id, input.applicationId),
        ),
      )
      .for("update")
      .limit(1);
    if (!application) return { ok: false, error: "Application not found." };

    let [packageRow] = await tx
      .select({ id: documentRequestPackages.id })
      .from(documentRequestPackages)
      .where(
        and(
          eq(documentRequestPackages.workspaceId, input.workspaceId),
          eq(documentRequestPackages.workflowEffectId, input.effectKey),
        ),
      )
      .limit(1);
    if (!packageRow) {
      [packageRow] = await tx
        .insert(documentRequestPackages)
        .values({
          workspaceId: input.workspaceId,
          applicationId: application.id,
          candidateId: application.candidateId,
          workflowEffectId: input.effectKey,
          version: 1,
          status: "pending",
          dueAt: input.dueAt ?? null,
          requestedById: input.actorUserId || null,
        })
        .onConflictDoNothing({
          target: [documentRequestPackages.workspaceId, documentRequestPackages.workflowEffectId],
        })
        .returning({ id: documentRequestPackages.id });
    }
    if (!packageRow) {
      [packageRow] = await tx
        .select({ id: documentRequestPackages.id })
        .from(documentRequestPackages)
        .where(
          and(
            eq(documentRequestPackages.workspaceId, input.workspaceId),
            eq(documentRequestPackages.workflowEffectId, input.effectKey),
          ),
        )
        .limit(1);
    }
    if (!packageRow) return { ok: false, error: "Document package could not be created." };

    const existing = await tx
      .select({ id: documentRequests.id })
      .from(documentRequests)
      .where(
        and(
          eq(documentRequests.workspaceId, input.workspaceId),
          eq(documentRequests.packageId, packageRow.id),
        ),
      );
    if (existing.length > 0) {
      return {
        ok: true,
        applicationId: application.id,
        candidateId: application.candidateId,
        packageId: packageRow.id,
        requestIds: existing.map((row) => row.id),
        reused: true,
      };
    }

    const inserted = await tx
      .insert(documentRequests)
      .values(
        input.items.map((item, index) => ({
          workspaceId: input.workspaceId,
          applicationId: application.id,
          candidateId: application.candidateId,
          packageId: packageRow.id,
          title: item.title.trim(),
          instructions: item.instructions?.trim() || null,
          dueAt: input.dueAt ?? null,
          requestedById: input.actorUserId || null,
          // Keep a per-item effect key for legacy consumers while the package
          // owns the canonical idempotency identity.
          workflowEffectId: `${input.effectKey}:${index}`,
        })),
      )
      .returning({ id: documentRequests.id });

    if (inserted.length === 0) {
      return { ok: false, error: "Document requests could not be created." };
    }

    await tx.insert(activityEvents).values({
      workspaceId: input.workspaceId,
      actorId: input.actorUserId || null,
      entityType: "candidate",
      entityId: application.candidateId,
      type: "document.requested",
      metadata: {
        applicationId: application.id,
        count: inserted.length,
        titles: input.items.map((item) => item.title.trim()),
        source: "workflow",
      },
    });

    const count = inserted.length;
    await createLocalizedPortalNotification({
      database: tx,
      workspaceId: input.workspaceId,
      candidateId: application.candidateId,
      type: "document_requested",
      params: { count, title: input.items[0]!.title.trim() },
      href: `/portal/applications/${application.id}`,
      metadata: { applicationId: application.id, count, source: "workflow" },
    });

    return {
      ok: true,
      applicationId: application.id,
      candidateId: application.candidateId,
      packageId: packageRow.id,
      requestIds: inserted.map((row) => row.id),
      reused: false,
    };
  });
}

export type RequestActivity =
  | "document.request_accepted"
  | "document.request_declined"
  | "document.request_waived"
  | "document.request_cancelled";

/** Audit trail for what happened to one request, on the candidate's timeline. */
export async function logRequestActivity(
  tx: DatabaseTransaction,
  input: {
    workspaceId: string;
    actorId: string | null;
    type: RequestActivity;
    request: { id: string; candidateId: string; applicationId: string; title: string };
    note?: string | null;
  },
) {
  await tx.insert(activityEvents).values({
    workspaceId: input.workspaceId,
    actorId: input.actorId,
    entityType: "candidate",
    entityId: input.request.candidateId,
    type: input.type,
    metadata: {
      requestId: input.request.id,
      applicationId: input.request.applicationId,
      title: input.request.title,
      ...(input.note ? { note: input.note } : {}),
    },
  });
}

/**
 * Ends one request: `cancelled` for one the candidate has not acted on, which
 * they are told about, `waived` for one no longer needed. Null when the request
 * is not in a state that allows it. The caller resumes waiting workflows once
 * the transaction committed.
 */
export async function closeRequestInTx(
  tx: DatabaseTransaction,
  input: { workspaceId: string; requestId: string; to: "cancelled" | "waived"; actorId: string | null },
) {
  const [row] = await tx
    .update(documentRequests)
    .set({ status: input.to, reviewedById: input.actorId, reviewedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(documentRequests.workspaceId, input.workspaceId),
        eq(documentRequests.id, input.requestId),
        inArray(documentRequests.status, requestStatusesBefore(input.to)),
      ),
    )
    .returning({
      id: documentRequests.id,
      title: documentRequests.title,
      candidateId: documentRequests.candidateId,
      applicationId: documentRequests.applicationId,
      packageId: documentRequests.packageId,
    });
  if (!row) return null;
  if (row.packageId) {
    await reconcileDocumentRequestPackage(tx, { workspaceId: input.workspaceId, packageId: row.packageId });
  }
  await logRequestActivity(tx, {
    workspaceId: input.workspaceId,
    actorId: input.actorId,
    type: input.to === "cancelled" ? "document.request_cancelled" : "document.request_waived",
    request: row,
  });
  if (input.to === "cancelled") {
    await createLocalizedPortalNotification({
      database: tx,
      workspaceId: input.workspaceId,
      candidateId: row.candidateId,
      type: "document_cancelled",
      params: { title: row.title },
      href: `/portal/applications/${row.applicationId}`,
      metadata: { requestId: row.id, applicationId: row.applicationId },
    });
  }
  return row;
}

/** Recompute package state from its item rows inside the caller's transaction. */
export async function reconcileDocumentRequestPackage(
  tx: DatabaseTransaction,
  input: { workspaceId: string; packageId: string },
  now = new Date(),
): Promise<"pending" | "completed" | "declined" | "cancelled"> {
  // Every item mutation calls this helper in the same transaction. Locking the
  // package first serializes concurrent uploads/reviews for one package, so a
  // second transaction recalculates against the first transaction's commit
  // instead of overwriting a completed package with a stale `pending` state.
  const [packageRow] = await tx
    .select({
      id: documentRequestPackages.id,
      status: documentRequestPackages.status,
      candidateId: documentRequestPackages.candidateId,
      applicationId: documentRequestPackages.applicationId,
    })
    .from(documentRequestPackages)
    .where(and(
      eq(documentRequestPackages.workspaceId, input.workspaceId),
      eq(documentRequestPackages.id, input.packageId),
    ))
    .for("update")
    .limit(1);
  if (!packageRow) return "cancelled";

  const rows = await tx
    .select({ status: documentRequests.status })
    .from(documentRequests)
    .where(and(
      eq(documentRequests.workspaceId, input.workspaceId),
      eq(documentRequests.packageId, input.packageId),
    ));
  // Cancelled items are history: they neither block nor count toward completion.
  const live = rows.filter((row) => row.status !== "cancelled");
  const status = live.length === 0
    ? "cancelled"
    : live.some((row) => row.status === "declined")
    ? "declined"
    : live.every((row) => row.status === "accepted" || row.status === "waived")
      ? "completed"
      : "pending";
  await tx
    .update(documentRequestPackages)
    .set({
      status,
      completedAt: status === "completed" ? now : null,
      resolvedAt: status === "pending" ? null : now,
      updatedAt: now,
    })
    .where(and(
      eq(documentRequestPackages.workspaceId, input.workspaceId),
      eq(documentRequestPackages.id, input.packageId),
    ));
  // Recorded with the change; the recovery and automation jobs carry it on.
  if (status === "completed" && packageRow.status !== "completed" && packageRow.applicationId) {
    await persistDomainEvent(tx, {
      name: "document_request.completed",
      workspaceId: input.workspaceId,
      aggregateType: "application",
      aggregateId: packageRow.applicationId,
      payload: {
        application: { id: packageRow.applicationId },
        candidate: { id: packageRow.candidateId },
        packageId: input.packageId,
      },
    });
  }
  return status;
}

/**
 * Expire candidate document packages whose recruiter deadline has passed.
 * Package expiry is deliberately separate from item review status: a request
 * remains auditable in the portal, while the workflow observes one canonical
 * terminal package state and can take its `expired` edge.
 */
export async function expireOverdueDocumentRequestPackages(
  database: typeof db = db,
  now = new Date(),
): Promise<{ workspaceId: string; packageId: string }[]> {
  return database.transaction(async (tx) => {
    const due = await tx
      .select({
        id: documentRequestPackages.id,
        workspaceId: documentRequestPackages.workspaceId,
        candidateId: documentRequestPackages.candidateId,
        applicationId: documentRequestPackages.applicationId,
      })
      .from(documentRequestPackages)
      .where(and(
        eq(documentRequestPackages.status, "pending"),
        lte(documentRequestPackages.dueAt, now),
      ))
      .orderBy(asc(documentRequestPackages.dueAt), asc(documentRequestPackages.id))
      .limit(200)
      .for("update", { skipLocked: true });

    if (due.length === 0) return [];
    const ids = due.map((row) => row.id);
    const expired = await tx
      .update(documentRequestPackages)
      .set({ status: "expired", resolvedAt: now, updatedAt: now })
      .where(and(
        inArray(documentRequestPackages.id, ids),
        eq(documentRequestPackages.status, "pending"),
      ))
      .returning({ id: documentRequestPackages.id, workspaceId: documentRequestPackages.workspaceId });

    for (const row of expired) {
      const original = due.find((candidate) => candidate.id === row.id);
      if (!original) continue;
      await tx.insert(activityEvents).values({
        workspaceId: row.workspaceId,
        actorId: null,
        entityType: "candidate",
        entityId: original.candidateId,
        type: "document.package_expired",
        metadata: { packageId: row.id, applicationId: original.applicationId, source: "system" },
      });
      await createLocalizedPortalNotification({
        database: tx,
        workspaceId: row.workspaceId,
        candidateId: original.candidateId,
        type: "document_expired",
        href: `/portal/applications/${original.applicationId}`,
        metadata: { packageId: row.id, applicationId: original.applicationId, source: "system" },
      });
    }
    return expired.map((row) => ({ workspaceId: row.workspaceId, packageId: row.id }));
  });
}

/**
 * Who should hear about a candidate's document request activity: the user who
 * asked for it while they are still a member of the workspace, otherwise the
 * hiring team of the application's job.
 */
export async function resolveDocumentRequestStaff(
  database: Pick<typeof db, "select">,
  input: { workspaceId: string; applicationId: string; requestedById: string | null },
): Promise<string[]> {
  if (input.requestedById) {
    const [membership] = await database
      .select({ userId: authMembers.userId })
      .from(authMembers)
      .where(and(
        eq(authMembers.organizationId, input.workspaceId),
        eq(authMembers.userId, input.requestedById),
      ))
      .limit(1);
    if (membership) return [membership.userId];
  }
  const team = await database
    .select({ userId: jobHiringTeam.userId })
    .from(jobHiringTeam)
    .innerJoin(applications, and(
      eq(applications.jobId, jobHiringTeam.jobId),
      eq(applications.workspaceId, input.workspaceId),
    ))
    .innerJoin(authMembers, and(
      eq(authMembers.userId, jobHiringTeam.userId),
      eq(authMembers.organizationId, input.workspaceId),
    ))
    .where(and(
      eq(jobHiringTeam.workspaceId, input.workspaceId),
      eq(applications.id, input.applicationId),
    ));
  return [...new Set(team.map((row) => row.userId))];
}

/**
 * Remind candidates about pending requests that are due within the lead window
 * or overdue (portal notification, at most one per interval per request, tracked
 * in `last_reminder_at`) and tell the requester once when a request is overdue.
 * Requests of closed applications and of expired/finished packages stay quiet.
 */
export async function sendDocumentRequestReminders(
  database: typeof db = db,
  now = new Date(),
): Promise<{ reminded: number; overdue: number }> {
  const horizon = new Date(now.getTime() + REQUEST_REMINDER_LEAD_HOURS * 3_600_000);
  const overdueFloor = new Date(now.getTime() - REQUEST_REMINDER_OVERDUE_DAYS * 86_400_000);
  const lastReminderCutoff = new Date(now.getTime() - REQUEST_REMINDER_INTERVAL_HOURS * 3_600_000);
  return database.transaction(async (tx) => {
    const rows = await tx
      .select({
        id: documentRequests.id,
        workspaceId: documentRequests.workspaceId,
        candidateId: documentRequests.candidateId,
        applicationId: documentRequests.applicationId,
        title: documentRequests.title,
        status: documentRequests.status,
        dueAt: documentRequests.dueAt,
        lastReminderAt: documentRequests.lastReminderAt,
        requestedById: documentRequests.requestedById,
        firstName: candidates.firstName,
        lastName: candidates.lastName,
        email: candidates.email,
      })
      .from(documentRequests)
      .innerJoin(applications, and(
        eq(applications.id, documentRequests.applicationId),
        eq(applications.workspaceId, documentRequests.workspaceId),
        eq(applications.status, "active"),
      ))
      .innerJoin(candidates, and(
        eq(candidates.id, documentRequests.candidateId),
        eq(candidates.workspaceId, documentRequests.workspaceId),
        isNull(candidates.deletedAt),
      ))
      .leftJoin(documentRequestPackages, eq(documentRequestPackages.id, documentRequests.packageId))
      .where(and(
        eq(documentRequests.status, "pending"),
        lte(documentRequests.dueAt, horizon),
        gte(documentRequests.dueAt, overdueFloor),
        or(isNull(documentRequests.lastReminderAt), lte(documentRequests.lastReminderAt, lastReminderCutoff)),
        or(isNull(documentRequests.packageId), eq(documentRequestPackages.status, "pending")),
      ))
      .orderBy(asc(documentRequests.dueAt), asc(documentRequests.id))
      .limit(200)
      .for("update", { of: documentRequests, skipLocked: true });

    let reminded = 0;
    let overdue = 0;
    for (const row of rows) {
      const kind = selectRequestReminder(row, now);
      if (!kind) continue;
      await createLocalizedPortalNotification({
        database: tx,
        workspaceId: row.workspaceId,
        candidateId: row.candidateId,
        type: "document_reminder",
        params: { kind, title: row.title },
        href: `/portal/applications/${row.applicationId}`,
        metadata: { requestId: row.id, applicationId: row.applicationId, kind },
      });
      await tx
        .update(documentRequests)
        .set({ lastReminderAt: now })
        .where(eq(documentRequests.id, row.id));
      reminded += 1;

      if (kind !== "overdue") continue;
      const candidateName = [row.firstName, row.lastName].filter(Boolean).join(" ") || row.email;
      const staff = await resolveDocumentRequestStaff(tx, row);
      if (staff.length > 0) {
        await notify(
          {
            workspaceId: row.workspaceId,
            actorUserId: null,
            surface: "system",
            event: {
              kind: "team",
              type: "documents_offers",
              applicationId: row.applicationId,
              audience: { members: staff },
            },
            notificationType: "document.request_overdue",
            title: "Document request overdue",
            body: `${candidateName} has not uploaded "${row.title}" and it is past its due date.`,
            href: `/dashboard/candidates/${row.candidateId}`,
            metadata: { requestId: row.id, applicationId: row.applicationId },
            copy: { key: "documentRequestOverdueStaff", values: { candidateName, documentTitle: row.title } },
            dedupeKey: `doc-request-overdue-${row.id}`,
          },
          tx,
        );
      }
      overdue += 1;
    }
    return { reminded, overdue };
  });
}
