import { z } from "zod";

import { taskCreateSchema, taskUpdateSchema } from "@/server/api/schemas";

import { TASK_DUE_VALUES, TASK_KINDS } from "@/features/tasks/url-filters";

import { defineContract } from "./core";
import { repeated } from "./list-params";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

const taskSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  description: z.string().nullable(),
  status: z.enum(["pending", "in_progress", "completed", "canceled"]),
  priority: z.enum(["low", "medium", "high", "urgent"]),
  dueDate: z.string().nullable(),
  completedAt: z.string().nullable(),
  ownerId: z.string().uuid(),
  candidateId: z.string().uuid().nullable(),
  applicationId: z.string().uuid().nullable(),
  jobId: z.string().uuid().nullable(),
  interviewId: z.string().uuid().nullable(),
  createdById: z.string().uuid().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const taskIdPath = z.object({ id: z.string().uuid() });
const taskQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().optional(),
  ownerId: z.string().uuid().optional(),
  status: z
    .enum(["pending", "in_progress", "completed", "canceled"])
    .optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  candidateId: z.string().uuid().optional(),
  applicationId: z.string().uuid().optional(),
  kind: repeated(z.enum(TASK_KINDS)),
  /** Days are those of the member who created the key. */
  due: repeated(z.enum(TASK_DUE_VALUES)),
  jobId: z.string().uuid().optional(),
  interviewId: z.string().uuid().optional(),
});

export const listTasksContract = defineContract({
  method: "GET",
  path: "/api/v1/tasks",
  operationId: "listTasks",
  summary: "List tasks",
  tags: ["Tasks"],
  auth: { scopes: ["tasks:read"] },
  access: { records: "scoped" },
  parameters: { query: taskQuery },
  responses: {
    200: successEnvelopeSchema(z.array(taskSchema)),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
  },
});

export const createTaskContract = defineContract({
  method: "POST",
  path: "/api/v1/tasks",
  operationId: "createTask",
  summary: "Create task",
  tags: ["Tasks"],
  auth: { scopes: ["tasks:write"] },
  access: {
    records: "scoped",
    refs: [
      { from: "body", field: "candidateId", resource: "candidate" },
      { from: "body", field: "applicationId", resource: "application" },
      { from: "body", field: "jobId", resource: "job" },
      { from: "body", field: "interviewId", resource: "interview" },
    ],
  },
  idempotent: true,
  requestBody: taskCreateSchema,
  responses: {
    201: successEnvelopeSchema(taskSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const getTaskContract = defineContract({
  method: "GET",
  path: "/api/v1/tasks/{id}",
  operationId: "getTask",
  summary: "Get task",
  tags: ["Tasks"],
  auth: { scopes: ["tasks:read"] },
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "task" },
    ],
  },
  parameters: { path: taskIdPath },
  responses: {
    200: successEnvelopeSchema(taskSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const updateTaskContract = defineContract({
  method: "PATCH",
  path: "/api/v1/tasks/{id}",
  operationId: "updateTask",
  summary: "Update task",
  tags: ["Tasks"],
  auth: { scopes: ["tasks:write"] },
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "task" },
      { from: "body", field: "candidateId", resource: "candidate" },
      { from: "body", field: "applicationId", resource: "application" },
      { from: "body", field: "jobId", resource: "job" },
      { from: "body", field: "interviewId", resource: "interview" },
    ],
  },
  parameters: { path: taskIdPath },
  requestBody: taskUpdateSchema,
  responses: {
    200: successEnvelopeSchema(taskSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const deleteTaskContract = defineContract({
  method: "DELETE",
  path: "/api/v1/tasks/{id}",
  operationId: "deleteTask",
  summary: "Delete task",
  tags: ["Tasks"],
  auth: { scopes: ["tasks:write"] },
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "task" },
    ],
  },
  parameters: { path: taskIdPath },
  responses: {
    200: successEnvelopeSchema(z.object({ deleted: z.boolean() })),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

const applicationPath = z.object({ id: z.string().uuid() });
const followUpSchema = z.object({
  id: z.string().uuid(),
  applicationId: z.string().uuid(),
  ownerId: z.string(),
  ownerName: z.string(),
  dueDate: z.string().nullable(),
  wakeOnReply: z.boolean(),
  note: z.string().nullable(),
});
export const followUpBodySchema = z.object({
  dueDate: z.iso.date().describe("Calendar day (YYYY-MM-DD) in the owner's time zone."),
  wakeOnReply: z.boolean().optional(),
  note: z.string().trim().max(2000).nullable().optional(),
  ownerId: z.string().min(1).optional(),
});

export const setFollowUpContract = defineContract({
  method: "PUT",
  path: "/api/v1/applications/{id}/follow-up",
  operationId: "setFollowUp",
  summary: "Set follow-up",
  description:
    "Creates or replaces the one open follow-up of this application and owner (default owner: the member who created the key). Omitted `wakeOnReply` and `note` are cleared. Repeating the same request changes nothing. Nothing here is visible to the candidate.",
  tags: ["Tasks"],
  auth: { scopes: ["tasks:write"], keyTypes: ["secret"] },
  access: { records: "scoped", refs: [{ from: "path", field: "id", resource: "application" }] },
  parameters: { path: applicationPath },
  requestBody: followUpBodySchema,
  responses: {
    200: successEnvelopeSchema(followUpSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const deleteFollowUpContract = defineContract({
  method: "DELETE",
  path: "/api/v1/applications/{id}/follow-up",
  operationId: "deleteFollowUp",
  summary: "Cancel follow-up",
  description:
    "Cancels the owner's open follow-up on this application (default owner: the member who created the key). `canceled` is 0 when there was none.",
  tags: ["Tasks"],
  auth: { scopes: ["tasks:write"], keyTypes: ["secret"] },
  access: { records: "scoped", refs: [{ from: "path", field: "id", resource: "application" }] },
  parameters: { path: applicationPath, query: z.object({ ownerId: z.string().min(1).optional() }) },
  responses: {
    200: successEnvelopeSchema(z.object({ canceled: z.number().int() })),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const tasksContracts = [
  listTasksContract,
  createTaskContract,
  getTaskContract,
  updateTaskContract,
  deleteTaskContract,
  setFollowUpContract,
  deleteFollowUpContract,
] as const;
