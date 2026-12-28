/** Shared set-up of the explanation suites. */
import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";

import { db, domainEventOutbox, member, user, workflowDefinitions, workflowDefinitionVersions } from "@harly/db";

import type { WorkspaceSearchActor } from "@/features/search/scope";
import type { Permission } from "@/features/workspaces/permissions";

import { semanticGraphHash } from "../definition/hash";
import { graphToLegacy } from "../definition/legacy-adapter";
import type { WorkflowGraphV2, WorkflowNode } from "../definition/schema-v2";
import type { ActionType, WorkflowEvent } from "../schema";

export const EVERY_PERMISSION: Permission[] = [
  "automations:manage",
  "candidates:view",
  "candidates:edit",
  "candidates:move",
  "candidates:reject",
  "candidates:delete",
  "jobs:view",
  "offers:manage",
  "integrations:manage",
];

export const actorOf = (
  workspaceId: string,
  userId: string,
  permissions: Permission[] = EVERY_PERMISSION,
  scope: WorkspaceSearchActor["scope"] = { jobAccess: "all", departments: [], regions: [] },
): WorkspaceSearchActor => ({ workspaceId, userId, permissions, scope });

export async function addOwner(workspaceId: string): Promise<string> {
  const id = `explain-owner-${randomUUID().slice(0, 8)}`;
  await db.insert(user).values({ id, name: "Explain Owner", email: `${id}@example.test`, createdAt: new Date(), updatedAt: new Date() });
  await db.insert(member).values({ id: `m-${id}`, organizationId: workspaceId, userId: id, role: "owner", createdAt: new Date() });
  return id;
}

export const literals = (values: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { kind: "literal" as const, value: value as string }]));

export const actionStep = (actionType: ActionType, input: Record<string, unknown>, id = "step"): WorkflowNode => ({
  id,
  type: "action",
  actionType,
  toolVersion: 1,
  failurePolicy: "stop",
  input: literals(input),
});

/** Trigger, the steps one after another, end. */
export function linearGraph(
  event: WorkflowEvent,
  steps: WorkflowNode[],
  filter?: Record<string, string>,
): WorkflowGraphV2 {
  const nodes: WorkflowNode[] = [{ id: "trigger", type: "trigger", event, filter }, ...steps, { id: "done", type: "end", result: "completed" }];
  const port = (node: WorkflowNode) => (node.type === "trigger" ? "next" : node.type === "condition" ? "true" : node.type === "delay" ? "elapsed" : "success");
  const edges = nodes.slice(0, -1).map((node, index) => ({
    id: `e${index}`,
    source: node.id,
    port: port(node),
    target: nodes[index + 1]!.id,
  }));
  if (steps.some((node) => node.type === "condition")) {
    nodes.push({ id: "stopped", type: "end", result: "stopped" });
    for (const node of steps) {
      if (node.type === "condition") edges.push({ id: `f-${node.id}`, source: node.id, port: "false", target: "stopped" });
    }
  }
  return { schemaVersion: 2, entryNodeId: "trigger", nodes, edges };
}

export async function publishedWorkflow(
  workspaceId: string,
  createdById: string,
  graph: WorkflowGraphV2,
  options: { publishedAt?: Date; createdAt?: Date } = {},
) {
  const publishedAt = options.publishedAt ?? new Date(Date.now() - 60_000);
  const recipe = graphToLegacy(graph);
  const base = {
    workspaceId,
    name: `Explain ${randomUUID().slice(0, 6)}`,
    triggerEvent: recipe.trigger.event,
    trigger: recipe.trigger,
    conditions: recipe.conditions,
    actions: recipe.actions,
    createdById,
  };
  const [definition] = await db
    .insert(workflowDefinitions)
    .values({ ...base, enabled: true, status: "published", engineVersion: 2, publishedAt, timeActivatedAt: publishedAt, createdAt: options.createdAt ?? publishedAt })
    .returning();
  const [version] = await db
    .insert(workflowDefinitionVersions)
    .values({ ...base, workflowId: definition!.id, version: 1, schemaVersion: 2, graph, contentHash: semanticGraphHash(graph), publishedAt })
    .returning();
  await db.update(workflowDefinitions).set({ publishedVersionId: version!.id }).where(eq(workflowDefinitions.id, definition!.id));
  return definition!.id;
}

export async function storedEvent(
  workspaceId: string,
  eventName: WorkflowEvent,
  payload: Record<string, unknown>,
  options: { createdAt?: Date; processed?: boolean } = {},
) {
  const [row] = await db
    .insert(domainEventOutbox)
    .values({
      workspaceId,
      eventName,
      eventVersion: 1,
      schemaVersion: 1,
      payload,
      // Dated by the database unless a case needs the past, like a real event:
      // pauses and resumes are stamped with that clock.
      createdAt: options.createdAt,
      publishedAt: options.createdAt ?? new Date(),
      automationsDispatchedAt: options.processed === false ? null : (options.createdAt ?? new Date()),
    })
    .returning();
  return row!;
}
