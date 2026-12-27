import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { interpolateTemplate } from "@/features/email-templates/interpolate";

import { defineAction } from "../define";
import { id } from "../support/schemas";

const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).default("medium"),
  dueDate: z.string().optional(),
  dueOffsetDays: z.coerce.number().int().min(0).max(365).optional(),
  ownerId: z.string().min(1).optional(),
  candidateId: z.string().min(1).optional(),
  applicationId: z.string().min(1).optional(),
  jobId: z.string().min(1).optional(),
});

export default defineAction<z.infer<typeof createTaskSchema>>({
  id: "create_task",
  version: 1,
  label: "Create task",
  schema: createTaskSchema,
  output: z.object({ taskId: id }).passthrough(),
  permission: "tasks:write",
  category: "tasks",
  effect: "internal_write",
  candidateVisible: false,
  targetFields: ["applicationId", "candidateId", "jobId"],
  outputFields: ["taskId"],
  integrationRequirements: [],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { taskId: "sim-task-00000000-0000-4000-8000-000000000001" },
  },
  manifest: {
    label: "Create task",
    description: "Create a recruiting to-do task assigned to a team member.",
    targetPolicy: "trigger",
    inputs: [
      {
        name: "title",
        type: "string",
        required: true,
        description: "Task title.",
        maxLength: 200,
        supportsBinding: true,
      },
      {
        name: "description",
        type: "string",
        required: false,
        description: "Task instructions.",
        maxLength: 2000,
        supportsBinding: true,
      },
      {
        name: "priority",
        type: "string",
        required: true,
        description: "Task priority level.",
        enum: ["low", "medium", "high", "urgent"],
        supportsBinding: false,
      },
      {
        name: "dueDate",
        type: "string",
        required: false,
        description: "Due date in YYYY-MM-DD format.",
        format: "iso_date",
        supportsBinding: true,
      },
      {
        name: "assigneeId",
        type: "string",
        required: false,
        description: "Team member user ID assigned to the task.",
        format: "uuid",
        supportsBinding: true,
        resourceType: "member",
      },
    ],
    outputs: [
      { path: "taskId", type: "string", nullable: false, description: "Created task ID" },
    ],
    examples: [
      {
        description: "Create high priority task to review references",
        input: {
          title: { kind: "literal", value: "Review candidate references" },
          priority: { kind: "literal", value: "high" },
        },
      },
    ],
  },
  ui: {
    group: "Task",
    icon: "check-circle",
    config: [
      { key: "title", kind: "text", required: true, maxLength: 200, placeholder: true },
      { key: "description", kind: "textarea", maxLength: 2000, placeholder: true },
      { key: "ownerId", kind: "owner" },
      { key: "priority", kind: "select", options: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "urgent" }] },
      { key: "dueOffsetDays", kind: "due-offset" },
    ],
    bindings: [{ path: "taskId", labelKey: "bindings.outputs.taskId", example: "tsk_123" }],
  },
  summarize: (input) => `Create task: ${input.title}`,
  async run(input, ctx) {
    const { activityEvents, db, tasks } = await import("@harly/db");
    const { effectiveTarget, loadTemplateValues } = await import("../support/runtime");
    const { assertTaskReferences } = await import("@/features/tasks/service");
    const database = ctx.database ?? db;
    const target = effectiveTarget(ctx);
    const candidateId = target.candidateId;
    const applicationId = target.applicationId;
    const jobId = target.jobId;
    const { values } = await loadTemplateValues(ctx, target);
    const title = interpolateTemplate(input.title, values);
    const description = input.description === undefined ? undefined : interpolateTemplate(input.description, values);
    try {
      await assertTaskReferences({
        workspaceId: ctx.workspaceId,
        ownerId: input.ownerId ?? ctx.actorUserId,
        links: { candidateId, applicationId, jobId, interviewId: null },
      });
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Invalid task references.",
      };
    }
    const [existingTask] = await database
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(
          eq(tasks.workspaceId, ctx.workspaceId),
          eq(tasks.workflowEffectId, ctx.effectKey),
        ),
      )
      .limit(1);
    if (existingTask) return { success: true, data: { taskId: existingTask.id } };

    let calculatedDueDate: Date | null = null;
    if (typeof input.dueOffsetDays === "number" && input.dueOffsetDays >= 0) {
      calculatedDueDate = new Date(Date.now() + input.dueOffsetDays * 24 * 60 * 60 * 1000);
    } else if (input.dueDate) {
      calculatedDueDate = new Date(input.dueDate);
    }

    const [created] = await database
      .insert(tasks)
      .values({
        workspaceId: ctx.workspaceId,
        title,
        description: description ?? null,
        priority: input.priority,
        status: "pending",
        dueDate: calculatedDueDate,
        ownerId: input.ownerId ?? ctx.actorUserId,
        candidateId,
        applicationId,
        jobId,
        createdById: ctx.actorUserId,
        workflowEffectId: ctx.effectKey,
      })
      .returning({ id: tasks.id });

    if (!created) return { success: false, error: "Task could not be created." };

    await database.insert(activityEvents).values({
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorUserId,
      entityType: "task",
      entityId: created.id,
      type: "task.created",
      metadata: { source: "workflow" },
    });

    return { success: true, data: { taskId: created.id } };
  },
});
