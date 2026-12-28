"use server";

import { revalidatePath } from "next/cache";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getTranslations } from "@/i18n/server";

import { db } from "@harly/db";
import { notify } from "@/features/comms/notify";
import { activityEvents, tasks } from "@harly/db";
import type { Permission } from "@/features/workspaces/permissions";
import {
  getRolePolicy,
  requireApplicationPermission,
  requireCandidatePermission,
  requireInterviewPermission,
  requireJobPermission,
  requirePermission,
} from "@/features/workspaces/permissions-server";
import { taskScopeSql, type WorkspaceSearchActor } from "@/features/search/scope";
import { createLogger } from "@/lib/logger";
import { logAuditEvent } from "@/lib/audit-log";
import { assertFollowUpOwner, FollowUpError } from "./follow-up";
import { assertTaskReferences, serializeTask, TaskMessageError } from "./service";
import { emitRealtimeInvalidation } from "@/server/events/emit";
import {
  persistDomainEvent,
  publishPersistedDomainEvents,
  type PersistedDomainEvent,
} from "@/server/events/emit";
import { REALTIME_EVENTS } from "@/server/events/registry";
import { emitWebhookEvent, webhookOptionsAfterPersist } from "@/server/webhooks/emit";
import { keepAlive } from "@harly/db/background";

const log = createLogger("tasks");

const taskDateInput = z
  .union([z.string().trim(), z.null()])
  .optional()
  .transform((value, ctx) => {
    if (value === undefined) return undefined;
    if (value === null || value === "") return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      ctx.addIssue({ code: "custom" });
      return z.NEVER;
    }
    const date = new Date(`${value}T00:00:00.000Z`);
    if (
      Number.isNaN(date.getTime()) ||
      date.toISOString().slice(0, 10) !== value
    ) {
      ctx.addIssue({ code: "custom" });
      return z.NEVER;
    }
    return date;
  });

type ValidationKey =
  | "invalidDueDate"
  | "titleRequired"
  | "titleTooLong"
  | "assigneeRequired"
  | "invalidTask";

/** Pick the translated message for a schema issue by its field, not its text. */
function validationKey(issue: { path: PropertyKey[]; code: string } | undefined): ValidationKey {
  switch (issue?.path[0]) {
    case "dueDate":
      return "invalidDueDate";
    case "ownerId":
      return "assigneeRequired";
    case "title":
      return issue?.code === "too_small" ? "titleRequired" : "titleTooLong";
    default:
      return "invalidTask";
  }
}

type TaskLinks = {
  candidateId?: string | null;
  applicationId?: string | null;
  jobId?: string | null;
  interviewId?: string | null;
};

/**
 * Every link a task write names must be inside the caller's role scope under
 * the task permission. This is the same rule the AI write tools apply, so the
 * UI and the agent refuse the same records. An absent or null link is skipped.
 */
async function linksInCallerScope(permission: Permission, links: TaskLinks): Promise<boolean> {
  try {
    if (links.applicationId) await requireApplicationPermission(permission, links.applicationId);
    if (links.candidateId) await requireCandidatePermission(permission, links.candidateId);
    if (links.jobId) await requireJobPermission(permission, links.jobId);
    if (links.interviewId) await requireInterviewPermission(permission, links.interviewId);
    return true;
  } catch {
    return false;
  }
}

/** The caller's scope in the shape the task visibility predicate takes. */
async function callerTaskActor(context: {
  organization: { id: string };
  user: { id: string };
  roleKey: string;
}): Promise<WorkspaceSearchActor> {
  const policy = await getRolePolicy(context.organization.id, context.roleKey);
  return {
    workspaceId: context.organization.id,
    userId: context.user.id,
    permissions: policy.permissions,
    scope: policy.scope,
  };
}

const createSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).default("medium"),
  status: z
    .enum(["pending", "in_progress", "completed", "canceled"])
    .default("pending"),
  dueDate: taskDateInput,
  ownerId: z.string().min(1),
  candidateId: z.string().uuid().optional().nullable(),
  applicationId: z.string().uuid().optional().nullable(),
  jobId: z.string().uuid().optional().nullable(),
  interviewId: z.string().uuid().optional().nullable(),
});

export type CreateTaskInput = z.input<typeof createSchema>;

export async function createTask(input: CreateTaskInput): Promise<{
  success: boolean;
  error?: string;
  taskId?: string;
  updatedAt?: string;
}> {
  const t = await getTranslations("server.tasks.actions");
  try {
    const parsed = createSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: t(validationKey(parsed.error.issues[0])) };
    }

    const context = await requirePermission("tasks:write");
    const { organization: workspace, user } = context;
    const data = parsed.data;

    const linkedInScope = await linksInCallerScope("tasks:write", {
      candidateId: data.candidateId,
      applicationId: data.applicationId,
      jobId: data.jobId,
      interviewId: data.interviewId,
    });
    if (!linkedInScope) return { success: false, error: t("outOfScope") };

    await assertTaskReferences({
      workspaceId: workspace.id,
      ownerId: data.ownerId,
      links: {
        candidateId: data.candidateId ?? null,
        applicationId: data.applicationId ?? null,
        jobId: data.jobId ?? null,
        interviewId: data.interviewId ?? null,
      },
    });

    let domainEvent: PersistedDomainEvent | undefined;
    const task = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(tasks)
        .values({
          workspaceId: workspace.id,
          title: data.title,
          description: data.description ?? null,
          priority: data.priority,
          status: data.status,
          completedAt: data.status === "completed" ? new Date() : null,
          dueDate: data.dueDate ?? null,
          ownerId: data.ownerId,
          candidateId: data.candidateId ?? null,
          applicationId: data.applicationId ?? null,
          jobId: data.jobId ?? null,
          interviewId: data.interviewId ?? null,
          createdById: user.id,
        })
        .returning({
          id: tasks.id,
          // Keep PostgreSQL's microsecond precision in the undo version. A JS
          // Date would truncate it and make a freshly-created task look stale.
          updatedAt: sql<string>`to_char(${tasks.updatedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        });

      if (!created) throw new Error("Failed to create task.");

      await tx.insert(activityEvents).values({
        workspaceId: workspace.id,
        actorId: user.id,
        entityType: "task",
        entityId: created.id,
        type: "task.created",
        metadata: { taskId: created.id, status: data.status },
      });

      if (data.ownerId !== user.id) {
        await notify(
          {
            workspaceId: workspace.id,
            actorUserId: user.id,
            surface: "dashboard",
            event: {
              kind: "team",
              type: "assignment",
              candidateId: data.candidateId ?? undefined,
              applicationId: data.applicationId ?? undefined,
              recipients: [data.ownerId],
              ownRecord: true,
            },
            notificationType: "task.assigned",
            title: `New task: ${data.title}`,
            body: `${user.name} assigned you a task.`,
            href: "/dashboard/tasks",
            copy: { key: "taskAssigned", values: { title: data.title, actor: user.name } },
            dedupeKey: `task-assigned:${created.id}`,
          },
          tx,
        );
      }

      domainEvent = await persistDomainEvent(tx, {
        name: "task.created",
        workspaceId: workspace.id,
        actorId: user.id,
        aggregateType: "task",
        aggregateId: created.id,
        // The links let automations filter by job and act on the candidate.
        payload: {
          task: {
            id: created.id,
            status: data.status,
            ownerId: data.ownerId,
            candidateId: data.candidateId ?? null,
            applicationId: data.applicationId ?? null,
            jobId: data.jobId ?? null,
            interviewId: data.interviewId ?? null,
          },
        },
      });

      return created;
    });

    if (domainEvent) await publishPersistedDomainEvents([domainEvent]);

    await logAuditEvent({
      workspaceId: workspace.id,
      actorId: user.id,
      actorEmail: user.email,
      action: "task.created",
      resourceType: "task",
      resourceId: task.id,
      metadata: { status: data.status, priority: data.priority },
    });

    revalidatePath("/dashboard/tasks");
    revalidatePath("/dashboard");
    keepAlive(emitRealtimeInvalidation({
      eventName: REALTIME_EVENTS.DASHBOARD_INVALIDATE,
      workspaceId: workspace.id,
      payload: { area: "tasks", taskId: task.id },
    }).catch(() => undefined), "emitRealtimeInvalidation");
    return {
      success: true,
      taskId: task.id,
      updatedAt: task.updatedAt,
    };
  } catch (error) {
    log.error(error, "createTask failed");
    return {
      success: false,
      error:
        error instanceof TaskMessageError ? t(error.key) : t("unableToCreate"),
    };
  }
}

const updateSchema = z.object({
  taskId: z.string().uuid(),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).optional().nullable(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  status: z
    .enum(["pending", "in_progress", "completed", "canceled"])
    .optional(),
  // Absent → undefined (leave the column untouched). Explicit null/"" → clear it.
  // The previous transform collapsed an absent value to null, so every
  // status-only update (e.g. a kanban drag) silently wiped the due date.
  dueDate: taskDateInput,
  ownerId: z.string().optional(),
  candidateId: z.string().uuid().optional().nullable(),
  applicationId: z.string().uuid().optional().nullable(),
  jobId: z.string().uuid().optional().nullable(),
  interviewId: z.string().uuid().optional().nullable(),
});

export type UpdateTaskInput = z.input<typeof updateSchema>;

export async function updateTask(
  input: UpdateTaskInput,
): Promise<{ success: boolean; error?: string }> {
  const t = await getTranslations("server.tasks.actions");
  try {
    const parsed = updateSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: t(validationKey(parsed.error.issues[0])) };
    }

    const context = await requirePermission("tasks:write");
    const { organization: workspace, user } = context;
    const { taskId, ...fields } = parsed.data;
    const actor = await callerTaskActor(context);

    // A task the caller cannot see is treated as missing, so its existence is
    // not revealed either.
    const [existing] = await db
      .select({
        ownerId: tasks.ownerId,
        candidateId: tasks.candidateId,
        applicationId: tasks.applicationId,
        jobId: tasks.jobId,
        interviewId: tasks.interviewId,
        kind: tasks.kind,
      })
      .from(tasks)
      .where(
        and(
          eq(tasks.id, taskId),
          eq(tasks.workspaceId, workspace.id),
          isNull(tasks.deletedAt),
          taskScopeSql(actor),
        ),
      )
      .limit(1);

    if (!existing) return { success: false, error: t("notFound") };

    if (!(await linksInCallerScope("tasks:write", fields))) {
      return { success: false, error: t("outOfScope") };
    }

    const ownerId = fields.ownerId ?? existing.ownerId;
    const links = {
      candidateId:
        fields.candidateId === undefined
          ? existing.candidateId
          : fields.candidateId,
      applicationId:
        fields.applicationId === undefined
          ? existing.applicationId
          : fields.applicationId,
      jobId: fields.jobId === undefined ? existing.jobId : fields.jobId,
      interviewId:
        fields.interviewId === undefined
          ? existing.interviewId
          : fields.interviewId,
    };

    await assertTaskReferences({
      workspaceId: workspace.id,
      ownerId,
      links,
    });
    if (existing.kind === "follow_up" && ownerId !== existing.ownerId && links.applicationId) {
      await assertFollowUpOwner(workspace.id, links.applicationId, ownerId);
    }

    const set: Record<string, unknown> = {};
    if (fields.title !== undefined) set.title = fields.title;
    if (fields.description !== undefined) set.description = fields.description;
    if (fields.priority !== undefined) set.priority = fields.priority;
    if (fields.dueDate !== undefined) set.dueDate = fields.dueDate;
    if (fields.ownerId !== undefined) set.ownerId = fields.ownerId;
    if (fields.candidateId !== undefined) set.candidateId = fields.candidateId;
    if (fields.applicationId !== undefined)
      set.applicationId = fields.applicationId;
    if (fields.jobId !== undefined) set.jobId = fields.jobId;
    if (fields.interviewId !== undefined) set.interviewId = fields.interviewId;

    if (fields.status !== undefined) {
      set.status = fields.status;
      if (fields.status === "completed") {
        set.completedAt = new Date();
      } else {
        set.completedAt = null;
      }
    }

    if (Object.keys(set).length === 0) {
      return { success: true };
    }

    let domainEvent: PersistedDomainEvent | undefined;
    const updated = await db.transaction(async (tx) => {
      const [task] = await tx
        .update(tasks)
        .set(set)
        .where(
          and(
            eq(tasks.id, taskId),
            eq(tasks.workspaceId, workspace.id),
            isNull(tasks.deletedAt),
            taskScopeSql(actor),
          ),
        )
        .returning();

      if (!task) throw new TaskMessageError("notFound", "Task not found.", "not_found");

      await tx.insert(activityEvents).values({
        workspaceId: workspace.id,
        actorId: user.id,
        entityType: "task",
        entityId: task.id,
        type: fields.status === "completed" ? "task.completed" : "task.updated",
        metadata: {
          taskId: task.id,
          status: fields.status ?? null,
        },
      });

      if (fields.ownerId && fields.ownerId !== user.id) {
        await notify(
          {
            workspaceId: workspace.id,
            actorUserId: user.id,
            surface: "dashboard",
            event: {
              kind: "team",
              type: "assignment",
              candidateId: task.candidateId ?? undefined,
              applicationId: task.applicationId ?? undefined,
              recipients: [fields.ownerId],
              ownRecord: true,
            },
            notificationType: "task.assigned",
            title: "Task reassigned to you",
            body: `${user.name} assigned you a task.`,
            href: "/dashboard/tasks",
            copy: { key: "taskReassigned", values: { actor: user.name } },
            dedupeKey: `task-assigned:${task.id}:${task.updatedAt.getTime()}`,
          },
          tx,
        );
      }

      domainEvent = await persistDomainEvent(tx, {
        name: fields.status === "completed" ? "task.completed" : "task.updated",
        workspaceId: workspace.id,
        actorId: user.id,
        aggregateType: "task",
        aggregateId: task.id,
        payload: { task: serializeTask(task) },
      });

      return task;
    });

    if (domainEvent) await publishPersistedDomainEvents([domainEvent]);
    if (domainEvent && fields.status === "completed") {
      await emitWebhookEvent(
        workspace.id,
        "task.completed",
        domainEvent.payload,
        webhookOptionsAfterPersist(domainEvent),
      );
    }

    await logAuditEvent({
      workspaceId: workspace.id,
      actorId: user.id,
      actorEmail: user.email,
      action: fields.status === "completed" ? "task.completed" : "task.updated",
      resourceType: "task",
      resourceId: updated.id,
      metadata: { status: fields.status ?? null },
    });

    revalidatePath("/dashboard/tasks");
    revalidatePath("/dashboard");
    keepAlive(emitRealtimeInvalidation({
      eventName: REALTIME_EVENTS.DASHBOARD_INVALIDATE,
      workspaceId: workspace.id,
      payload: { area: "tasks", taskId: updated.id },
    }).catch(() => undefined), "emitRealtimeInvalidation");
    return { success: true };
  } catch (error) {
    log.error(error, "updateTask failed");
    if (error instanceof FollowUpError) {
      const tFollowUp = await getTranslations("features.followUps.errors");
      return { success: false, error: tFollowUp(error.key) };
    }
    return {
      success: false,
      error:
        error instanceof TaskMessageError ? t(error.key) : t("unableToUpdate"),
    };
  }
}

/**
 * Complete every open task owned by the signed-in user in one SQL statement.
 *
 * This deliberately does not accept task ids: callers cannot accidentally
 * complete a teammate's task, and the update cannot be partially applied when
 * a task list is paginated or changes between the AI preview and confirmation.
 */
export async function completeMyOpenTasks(): Promise<{
  success: boolean;
  error?: string;
  updatedCount?: number;
}> {
  const t = await getTranslations("server.tasks.actions");
  try {
    const { organization: workspace, user } =
      await requirePermission("tasks:write");

    const domainEvents: PersistedDomainEvent[] = [];
    const updated = await db.transaction(async (tx) => {
      const rows = await tx
        .update(tasks)
        .set({ status: "completed", completedAt: new Date() })
        .where(
          and(
            eq(tasks.workspaceId, workspace.id),
            eq(tasks.ownerId, user.id),
            isNull(tasks.deletedAt),
            or(eq(tasks.status, "pending"), eq(tasks.status, "in_progress")),
          ),
        )
        .returning();

      for (const row of rows) {
        await tx.insert(activityEvents).values({
          workspaceId: workspace.id,
          actorId: user.id,
          entityType: "task",
          entityId: row.id,
          type: "task.completed",
          metadata: { taskId: row.id },
        });
        domainEvents.push(
          await persistDomainEvent(tx, {
            name: "task.completed",
            workspaceId: workspace.id,
            actorId: user.id,
            aggregateType: "task",
            aggregateId: row.id,
            payload: { task: serializeTask(row) },
          }),
        );
      }
      return rows;
    });

    await publishPersistedDomainEvents(domainEvents);
    await Promise.all(
      domainEvents.map((event) =>
        emitWebhookEvent(
          workspace.id,
          "task.completed",
          event.payload,
          webhookOptionsAfterPersist(event),
        ),
      ),
    );

    if (updated.length > 0) {
      await logAuditEvent({
        workspaceId: workspace.id,
        actorId: user.id,
        actorEmail: user.email,
        action: "task.bulk_completed",
        resourceType: "task",
        metadata: { count: updated.length },
      });
    }

    revalidatePath("/dashboard/tasks");
    revalidatePath("/dashboard");
    if (updated.length > 0) {
      keepAlive(emitRealtimeInvalidation({
        eventName: REALTIME_EVENTS.DASHBOARD_INVALIDATE,
        workspaceId: workspace.id,
        payload: { area: "tasks", count: updated.length },
      }).catch(() => undefined), "emitRealtimeInvalidation");
    }
    return { success: true, updatedCount: updated.length };
  } catch (error) {
    log.error(error, "completeMyOpenTasks failed");
    return { success: false, error: t("unableToComplete") };
  }
}

export async function deleteTask(
  taskId: string,
  expectedUpdatedAt?: string,
): Promise<{ success: boolean; error?: string }> {
  const t = await getTranslations("server.tasks.actions");
  try {
    const context = await requirePermission("tasks:write");
    const { organization: workspace, user } = context;
    const actor = await callerTaskActor(context);

    let domainEvent: PersistedDomainEvent | undefined;
    const deleted = await db.transaction(async (tx) => {
      const rows = await tx
        .update(tasks)
        .set({ deletedAt: new Date() })
        .where(
          and(
            eq(tasks.id, taskId),
            eq(tasks.workspaceId, workspace.id),
            isNull(tasks.deletedAt),
            taskScopeSql(actor),
            expectedUpdatedAt
              ? sql`${tasks.updatedAt} = ${expectedUpdatedAt}::timestamptz`
              : undefined,
          ),
        )
        .returning({ id: tasks.id, jobId: tasks.jobId, applicationId: tasks.applicationId, candidateId: tasks.candidateId });

      if (rows[0]) {
        await tx.insert(activityEvents).values({
          workspaceId: workspace.id,
          actorId: user.id,
          entityType: "task",
          entityId: rows[0].id,
          type: "task.deleted",
          metadata: { taskId: rows[0].id },
        });
        domainEvent = await persistDomainEvent(tx, {
          name: "task.deleted",
          workspaceId: workspace.id,
          actorId: user.id,
          aggregateType: "task",
          aggregateId: rows[0].id,
          // The job, so an endpoint limited to some jobs gets only its own.
          payload: { task: rows[0] },
        });
      }
      return rows;
    });

    if (domainEvent) await publishPersistedDomainEvents([domainEvent]);

    if (deleted.length === 0) {
      return {
        success: false,
        error: expectedUpdatedAt
          ? t("changedAfterAction")
          : t("notFound"),
      };
    }

    await logAuditEvent({
      workspaceId: workspace.id,
      actorId: user.id,
      actorEmail: user.email,
      action: "task.deleted",
      resourceType: "task",
      resourceId: deleted[0].id,
      severity: "warning",
    });

    revalidatePath("/dashboard/tasks");
    revalidatePath("/dashboard");
    keepAlive(emitRealtimeInvalidation({
      eventName: REALTIME_EVENTS.DASHBOARD_INVALIDATE,
      workspaceId: workspace.id,
      payload: { area: "tasks", taskId: deleted[0].id },
    }).catch(() => undefined), "emitRealtimeInvalidation");
    return { success: true };
  } catch (error) {
    log.error(error, "deleteTask failed");
    return { success: false, error: t("unableToDelete") };
  }
}
