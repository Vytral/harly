import "server-only";

import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";

import { applications, candidates, db, jobs, tasks } from "@harly/db";
import { notifyMany } from "@/features/comms/notify";
import { announceTaskDue } from "@/server/events/product-events";

import { followUpDaySql, ownerTodaySql } from "./follow-up-sql";

/** Tasks that fell due longer ago than this are not announced (no backlog flood). */
const LOOKBACK_DAYS = 7;
/** Rows handled per run; the scheduler calls again, so a backlog drains. */
const BATCH_SIZE = 500;

export type DueReminderResult = { due: number; notified: number };

/**
 * In-app notification for every open task whose due day has come (or passed
 * within the last week), sent to its owner exactly once per task and due date.
 *
 * Idempotent by construction: each notification carries a stable `dedupe_key`
 * (`task-due:<task>:<due day>`) under the table's unique index, so re-running,
 * overlapping runs and retried deliveries never notify twice. Moving the due
 * date makes it a new reminder. Due dates are date-only values stored at UTC
 * midnight, so a task is due from the start of that UTC day; a follow-up from
 * the start of that day where its owner is.
 */
export async function notifyDueTasks(now = new Date()): Promise<DueReminderResult> {
  const today = now.toISOString().slice(0, 10);
  const startOfToday = new Date(`${today}T00:00:00.000Z`);
  const earliest = new Date(startOfToday.getTime() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000);

  const dueTasks = await db
    .select({
      id: tasks.id,
      workspaceId: tasks.workspaceId,
      ownerId: tasks.ownerId,
      title: tasks.title,
      dueDate: tasks.dueDate,
      candidateId: tasks.candidateId,
      applicationId: tasks.applicationId,
    })
    .from(tasks)
    .where(
      and(
        isNull(tasks.deletedAt),
        inArray(tasks.status, ["pending", "in_progress"]),
        isNotNull(tasks.dueDate),
        or(
          and(sql`${tasks.kind} is distinct from 'follow_up'`, lte(tasks.dueDate, startOfToday)),
          // A follow-up falls due on its owner's calendar day, while the person
          // and their application are still there to follow up.
          and(
            eq(tasks.kind, "follow_up"),
            sql`${followUpDaySql()} <= ${ownerTodaySql(tasks.workspaceId, tasks.ownerId, now)}`,
            sql`not exists (select 1 from ${candidates} where ${candidates.id} = ${tasks.candidateId} and ${candidates.deletedAt} is not null)`,
            sql`not exists (select 1 from ${applications} inner join ${jobs} on ${jobs.id} = ${applications.jobId} where ${applications.id} = ${tasks.applicationId} and (${applications.status} <> 'active' or ${jobs.deletedAt} is not null))`,
          ),
        ),
        gte(tasks.dueDate, earliest),
      ),
    )
    .orderBy(asc(tasks.dueDate))
    .limit(BATCH_SIZE);

  if (dueTasks.length === 0) return { due: 0, notified: 0 };

  let notified = 0;
  for (const [workspaceId, own] of Map.groupBy(dueTasks, (task) => task.workspaceId)) {
    const { created } = await notifyMany(
      own.map((task) => {
        const dueDay = task.dueDate!.toISOString().slice(0, 10);
        const overdue = dueDay < today;
        return {
          workspaceId,
          actorUserId: null,
          surface: "system" as const,
          event: {
            kind: "team" as const,
            type: "assignment" as const,
            candidateId: task.candidateId ?? undefined,
            applicationId: task.applicationId ?? undefined,
            recipients: [task.ownerId],
            ownRecord: true,
          },
          notificationType: "task.due",
          title: overdue ? `Task overdue: ${task.title}` : `Task due today: ${task.title}`,
          body: overdue ? `This task was due on ${dueDay}.` : "This task is due today.",
          href: task.candidateId ? `/dashboard/candidates/${task.candidateId}` : "/dashboard/tasks",
          metadata: {
            taskId: task.id,
            candidateId: task.candidateId,
            applicationId: task.applicationId,
          },
          copy: {
            key: overdue ? "taskOverdue" : "taskDueToday",
            values: { title: task.title, dueDate: dueDay },
          },
          dedupeKey: `task-due:${task.id}:${dueDay}`,
        };
      }),
    );
    notified += created;
    for (const task of own) await announceTaskDue(workspaceId, task.id);
  }

  return { due: dueTasks.length, notified };
}
