import "server-only";

import { and, asc, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";

import {
  activityEvents,
  applications,
  candidatePortalNotifications,
  candidates,
  db,
  documentRequestPackages,
  documentRequests,
  jobHiringTeam,
  member as authMembers,
  notifications,
} from "@harly/db";

import { withNotificationCopy } from "@/features/notifications/copy";
import {
  REQUEST_REMINDER_INTERVAL_HOURS,
  REQUEST_REMINDER_LEAD_HOURS,
  REQUEST_REMINDER_OVERDUE_DAYS,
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
    await tx.insert(candidatePortalNotifications).values({
      workspaceId: input.workspaceId,
      candidateId: application.candidateId,
      type: "document_requested",
      title: count === 1 ? "A document was requested" : `${count} documents were requested`,
      body:
        count === 1
          ? `Please upload: ${input.items[0]!.title.trim()}.`
          : `You have ${count} documents to upload for your application.`,
      href: `/portal/applications/${application.id}`,
      metadata: withNotificationCopy(
        { applicationId: application.id, count, source: "workflow" },
        { key: "documentRequested", values: { count, title: input.items[0]!.title.trim() } },
      ),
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
    .select({ id: documentRequestPackages.id })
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
      await tx.insert(candidatePortalNotifications).values({
        workspaceId: row.workspaceId,
        candidateId: original.candidateId,
        type: "document_expired",
        title: "Document request expired",
        body: "A document request passed its deadline. Contact the recruiting team if you need more time.",
        href: `/portal/applications/${original.applicationId}`,
        metadata: withNotificationCopy(
          { packageId: row.id, applicationId: original.applicationId, source: "system" },
          { key: "documentRequestExpired" },
        ),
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
      await tx.insert(candidatePortalNotifications).values({
        workspaceId: row.workspaceId,
        candidateId: row.candidateId,
        type: "document_reminder",
        title: kind === "overdue" ? "Document is overdue" : "Document due soon",
        body: kind === "overdue"
          ? `"${row.title}" is past its deadline. Please upload it as soon as you can.`
          : `Please upload "${row.title}" before the deadline.`,
        href: `/portal/applications/${row.applicationId}`,
        metadata: withNotificationCopy(
          { requestId: row.id, applicationId: row.applicationId, kind },
          {
            key: kind === "overdue" ? "documentRequestOverdue" : "documentRequestDueSoon",
            values: { title: row.title },
          },
        ),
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
        await tx
          .insert(notifications)
          .values(staff.map((userId) => ({
            workspaceId: row.workspaceId,
            userId,
            actorId: null,
            type: "document.request_overdue",
            title: "Document request overdue",
            body: `${candidateName} has not uploaded "${row.title}" and it is past its due date.`,
            href: `/dashboard/candidates/${row.candidateId}`,
            metadata: withNotificationCopy(
              { requestId: row.id, applicationId: row.applicationId },
              { key: "documentRequestOverdueStaff", values: { candidateName, documentTitle: row.title } },
            ),
            dedupeKey: `doc-request-overdue-${row.id}`,
          })))
          .onConflictDoNothing({
            target: [notifications.workspaceId, notifications.userId, notifications.dedupeKey],
          });
      }
      overdue += 1;
    }
    return { reminded, overdue };
  });
}
