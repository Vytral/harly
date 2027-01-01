import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";

import { member, db, notifications, tasks } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";
import { notifyDueTasks } from "./due-reminders";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-06-10T09:30:00.000Z");
const dayStart = (offsetDays: number) =>
  new Date(Date.parse("2026-06-10T00:00:00.000Z") + offsetDays * DAY);

describe.skipIf(!runPipelineIntegration)("due task reminders (database)", () => {
  let fx: PipelineFixture;
  const ids: Record<string, string> = {};

  async function addTask(
    key: string,
    values: Partial<typeof tasks.$inferInsert> & { title: string },
  ) {
    const [row] = await db
      .insert(tasks)
      .values({
        workspaceId: fx.workspaceId,
        ownerId: fx.userId,
        createdById: fx.userId,
        ...values,
      })
      .returning({ id: tasks.id });
    ids[key] = row.id;
  }

  async function reminders() {
    return db
      .select({ metadata: notifications.metadata, type: notifications.type })
      .from(notifications)
      .where(and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.type, "task.due")));
  }

  beforeAll(async () => {
    fx = await createPipelineFixture();
    // Only members are notified.
    await db.insert(member).values({
      id: `owner-${fx.userId}`,
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "owner",
      createdAt: new Date(),
    });
    await addTask("today", { title: "Call Ada", dueDate: dayStart(0) });
    await addTask("overdue", { title: "Send contract", dueDate: dayStart(-2), status: "in_progress" });
    await addTask("future", { title: "Later", dueDate: dayStart(1) });
    await addTask("done", { title: "Done", dueDate: dayStart(-1), status: "completed" });
    await addTask("ancient", { title: "Ancient", dueDate: dayStart(-60) });
    await addTask("none", { title: "No date" });
    await addTask("trashed", { title: "Trashed", dueDate: dayStart(0), deletedAt: new Date() });
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  it("notifies the owner once for tasks due today or recently overdue", async () => {
    const first = await notifyDueTasks(NOW);
    expect(first).toEqual({ due: 2, notified: 2 });
    const rows = await reminders();
    const taskIds = rows.map((row) => (row.metadata as { taskId: string }).taskId).sort();
    expect(taskIds).toEqual([ids.today, ids.overdue].sort());
  });

  it("does not notify again on later runs, but does when the due date moves", async () => {
    expect(await notifyDueTasks(NOW)).toEqual({ due: 2, notified: 0 });
    expect(await notifyDueTasks(new Date(NOW.getTime() + 3 * 60 * 60 * 1000))).toEqual({
      due: 2,
      notified: 0,
    });
    await db.update(tasks).set({ dueDate: dayStart(-1) }).where(eq(tasks.id, ids.today));
    expect(await notifyDueTasks(NOW)).toEqual({ due: 2, notified: 1 });
  });

  it("announces a task whose day arrives later", async () => {
    const tomorrow = new Date(NOW.getTime() + DAY);
    const result = await notifyDueTasks(tomorrow);
    expect(result.notified).toBeGreaterThanOrEqual(1);
    expect((await reminders()).length).toBeGreaterThanOrEqual(4);
  });
});
