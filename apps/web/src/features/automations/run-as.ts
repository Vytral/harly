import "server-only";

import { and, eq, isNull, max, sql } from "drizzle-orm";

import { ApiError } from "@harly/api";
import { db, member, user, workflowDefinitions, workflowDefinitionVersions, type WorkflowDefinition } from "@harly/db";

import { actorHasPermission, isUnrestrictedScope, type WorkspaceSearchActor } from "@/features/search/scope";
import { actorCanAccess, resolveActorAccess } from "@/features/workspaces/actor-access";
import type { Permission } from "@/features/workspaces/permissions";
import { getTranslations } from "@/i18n/server";

import { parseGraph, type WorkflowGraphV2 } from "./definition/schema-v2";
import { legacyToGraph } from "./definition/legacy-adapter";
import { getAutomationTool } from "./registry";
import type { Action, Conditions, Trigger } from "./schema";

/**
 * Who an automation runs as (`createdById`): its actions have that member's
 * permissions and role scope. Nobody may get, through somebody else, what they
 * could not do themselves.
 */

type Database = typeof db;

export type GraphNeeds = { permissions: Permission[]; jobIds: string[] };

export function graphNeeds(graph: WorkflowGraphV2): GraphNeeds {
  const permissions = new Set<Permission>();
  const jobIds = new Set<string>();
  const addJob = (value: unknown) => {
    if (typeof value === "string" && value) jobIds.add(value);
  };
  for (const node of graph.nodes) {
    if (node.type === "trigger") addJob(node.filter?.jobId);
    if (node.type !== "action") continue;
    const tool = getAutomationTool(node.actionType, node.toolVersion);
    if (tool?.requiresPermission) permissions.add(tool.requiresPermission as Permission);
    const jobId = node.input.jobId;
    if (jobId?.kind === "literal") addJob(jobId.value);
  }
  return { permissions: [...permissions].sort(), jobIds: [...jobIds] };
}

const scopeKey = (actor: WorkspaceSearchActor) =>
  JSON.stringify([
    actor.scope.jobAccess,
    [...actor.scope.departments].sort(),
    [...actor.scope.regions].sort(),
  ]);

/** Whether `actor` reaches everything `runner` reaches. Equal limits or none. */
export function scopeCovers(actor: WorkspaceSearchActor, runner: WorkspaceSearchActor): boolean {
  return (
    actor.userId === runner.userId || isUnrestrictedScope(actor.scope) || scopeKey(actor) === scopeKey(runner)
  );
}

export type Shortfall = { permissions: Permission[]; jobs: number };

export async function shortfall(
  access: WorkspaceSearchActor,
  needs: GraphNeeds,
  database: Database = db,
): Promise<Shortfall> {
  let jobs = 0;
  for (const id of needs.jobIds) {
    if (!(await actorCanAccess(access, "job", id, database))) jobs += 1;
  }
  return { permissions: needs.permissions.filter((key) => !actorHasPermission(access, key)), jobs };
}

export const isShort = (missing: Shortfall) => missing.permissions.length > 0 || missing.jobs > 0;

/** The graph that runs now, or the draft of an automation never published. */
async function liveGraph(database: Database, definition: WorkflowDefinition): Promise<WorkflowGraphV2> {
  if (definition.publishedVersionId) {
    const [version] = await database
      .select({ graph: workflowDefinitionVersions.graph })
      .from(workflowDefinitionVersions)
      .where(eq(workflowDefinitionVersions.id, definition.publishedVersionId));
    if (version?.graph) return parseGraph(version.graph);
  }
  return legacyToGraph({
    trigger: definition.trigger as Trigger,
    conditions: definition.conditions as Conditions,
    actions: definition.actions as Action[],
  });
}

export async function activeMemberNames(workspaceId: string, database: Database = db) {
  return database
    .select({ id: member.userId, name: sql<string>`coalesce(nullif(${user.name}, ''), ${user.email})` })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, workspaceId), eq(member.status, "active")))
    .orderBy(user.name);
}

export type RunAsProblem = "gone" | "cannot";

/**
 * Automations that are on or paused whose member left, is suspended, or lost
 * what a step needs: flagged before a run fails.
 */
export async function runAsProblems(
  workspaceId: string,
  definitions: readonly WorkflowDefinition[],
  database: Database = db,
): Promise<Map<string, RunAsProblem>> {
  const problems = new Map<string, RunAsProblem>();
  const access = new Map<string, Awaited<ReturnType<typeof resolveActorAccess>>>();
  for (const definition of definitions) {
    if (definition.status === "draft" || definition.deletedAt) continue;
    const userId = definition.createdById;
    if (userId && !access.has(userId)) access.set(userId, await resolveActorAccess(workspaceId, userId, database));
    const runner = userId ? access.get(userId) : null;
    if (!runner) {
      problems.set(definition.id, "gone");
      continue;
    }
    try {
      const needs = graphNeeds(await liveGraph(database, definition));
      if (isShort(await shortfall(runner, needs, database))) problems.set(definition.id, "cannot");
    } catch {
      // A graph this release cannot read is reported by the builder.
    }
  }
  return problems;
}

/**
 * Make another member the one an automation runs as, by publishing the live
 * version again in their name. The draft is left alone. Runs already started
 * keep the version, and so the member, they started with.
 */
export async function transferWorkflowOwner(input: {
  workspaceId: string;
  id: string;
  actorId: string;
  newOwnerId: string;
  database?: Database;
}): Promise<{ previousOwnerId: string | null; version: number | null }> {
  const t = await getTranslations("server.automations.runAs");
  return (input.database ?? db).transaction(async (tx) => {
    const database = tx as unknown as Database;
    const [definition] = await tx
      .select()
      .from(workflowDefinitions)
      .where(
        and(
          eq(workflowDefinitions.workspaceId, input.workspaceId),
          eq(workflowDefinitions.id, input.id),
          isNull(workflowDefinitions.deletedAt),
        ),
      )
      .for("update");
    if (!definition) throw ApiError.notFound(t("notFound"));
    // Held until commit, so neither can be removed or demoted half way.
    await tx
      .select({ id: member.id })
      .from(member)
      .where(eq(member.organizationId, input.workspaceId))
      .for("share");

    const actor = await resolveActorAccess(input.workspaceId, input.actorId, database);
    if (!actor || !actorHasPermission(actor, "automations:manage")) throw ApiError.forbidden(t("notAllowed"));
    const next = await resolveActorAccess(input.workspaceId, input.newOwnerId, database);
    if (!next) throw ApiError.unprocessable(t("notActive"));

    const needs = graphNeeds(await liveGraph(database, definition));
    const theirs = await shortfall(next, needs, database);
    if (isShort(theirs)) {
      throw ApiError.unprocessable(t("newOwnerLacks", { what: describe(theirs) }));
    }
    const mine = await shortfall(actor, needs, database);
    if (isShort(mine)) throw ApiError.forbidden(t("youLack", { what: describe(mine) }));
    if (!scopeCovers(actor, next)) throw ApiError.forbidden(t("widerScope"));

    const previousOwnerId = definition.createdById;
    if (previousOwnerId === input.newOwnerId) return { previousOwnerId, version: null };

    let version: typeof workflowDefinitionVersions.$inferSelect | undefined;
    if (definition.publishedVersionId) {
      const [live] = await tx
        .select()
        .from(workflowDefinitionVersions)
        .where(eq(workflowDefinitionVersions.id, definition.publishedVersionId));
      if (live) {
        const [agg] = await tx
          .select({ latest: max(workflowDefinitionVersions.version) })
          .from(workflowDefinitionVersions)
          .where(eq(workflowDefinitionVersions.workflowId, definition.id));
        [version] = await tx
          .insert(workflowDefinitionVersions)
          .values({
            ...live,
            id: undefined,
            publishedAt: new Date(),
            version: (agg?.latest ?? 0) + 1,
            createdById: input.newOwnerId,
            publishedById: input.actorId,
          })
          .returning();
      }
    }
    await tx
      .update(workflowDefinitions)
      .set({
        createdById: input.newOwnerId,
        ...(version ? { publishedVersionId: version.id, definitionVersion: version.version } : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(workflowDefinitions.id, definition.id));
    return { previousOwnerId, version: version?.version ?? null };
  });
}

const describe = (missing: Shortfall) =>
  [...missing.permissions, ...(missing.jobs > 0 ? ["jobs"] : [])].join(", ");

/**
 * Publishing a change to an automation that runs as somebody else is giving
 * that member's powers to what you wrote. Somebody who took part (author,
 * approver or publisher) must hold what its steps need.
 */
export async function assertMayPublishAs(
  database: Database,
  input: {
    workspaceId: string;
    runnerId: string | null;
    participantIds: ReadonlyArray<string | null>;
    graph: WorkflowGraphV2;
  },
): Promise<void> {
  const participants = input.participantIds.filter((id): id is string => Boolean(id));
  if (!input.runnerId || participants.includes(input.runnerId)) return;
  const runner = await resolveActorAccess(input.workspaceId, input.runnerId, database);
  // Nobody to borrow from: its runs fail until it is given to somebody.
  if (!runner) return;
  const needs = graphNeeds(input.graph);
  for (const id of new Set(participants)) {
    const access = await resolveActorAccess(input.workspaceId, id, database);
    if (access && scopeCovers(access, runner) && !isShort(await shortfall(access, needs, database))) return;
  }
  const t = await getTranslations("server.automations.runAs");
  throw ApiError.forbidden(t("publishBeyondYou"));
}
