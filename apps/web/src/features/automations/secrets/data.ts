import "server-only";

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";

import { ApiError } from "@harly/api";
import {
  db,
  user,
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowDrafts,
  workspaceSecrets,
} from "@harly/db";

import { getTranslations } from "@/i18n/server";
import { logAuditEvent } from "@/lib/audit-log";
import { encryptSecret, isEncryptionConfigured } from "@/lib/crypto";
import { enforceRateLimit } from "@/server/api/ratelimit";

import { workflowGraphV2Schema } from "../definition/schema-v2";
import { actorHasPermission } from "../runtime/workflow-permissions";
import { MAX_DESCRIPTION_LENGTH, MAX_VALUE_LENGTH, MIN_VALUE_LENGTH } from "./limits";
import {
  SECRET_NAME_PATTERN,
  secretNamesInActions,
  secretNamesInGraph,
} from "./references";

const WRITE_LIMIT = { limit: 30, windowMs: 60_000 } as const;
/** Header values must be printable ASCII; anything else fails inside `fetch`. */
const VALUE_PATTERN = /^[\x20-\x7e]+$/;

export type SecretUsage = {
  workflowId: string;
  workflowName: string;
  published: boolean;
  draft: boolean;
};

export type SecretSummary = {
  id: string;
  name: string;
  description: string | null;
  createdByName: string | null;
  updatedAt: string;
  usedBy: SecretUsage[];
};

type Actor = { workspaceId: string; actorId: string };

async function translator() {
  return getTranslations("server.automations.secrets");
}

async function assertManages({ workspaceId, actorId }: Actor) {
  const allowed = await actorHasPermission(db, workspaceId, actorId, "integrations:manage");
  if (!allowed.ok) {
    const t = await translator();
    throw ApiError.forbidden(t("forbidden"));
  }
}

async function assertMayWrite(actor: Actor) {
  await assertManages(actor);
  await enforceRateLimit(
    `automation-secrets:${actor.workspaceId}:${actor.actorId}`,
    WRITE_LIMIT,
  );
}

async function checkName(name: string) {
  if (SECRET_NAME_PATTERN.test(name)) return name;
  const t = await translator();
  throw ApiError.unprocessable(t("invalidName"));
}

async function checkDescription(description: string | null | undefined) {
  const trimmed = description?.trim() || null;
  if (trimmed && trimmed.length > MAX_DESCRIPTION_LENGTH) {
    const t = await translator();
    throw ApiError.unprocessable(t("descriptionTooLong", { max: MAX_DESCRIPTION_LENGTH }));
  }
  return trimmed;
}

/** Errors never quote the value, not even a character of it. */
async function encryptValue(value: string) {
  const t = await translator();
  if (value.length < MIN_VALUE_LENGTH || value.length > MAX_VALUE_LENGTH) {
    throw ApiError.unprocessable(
      t("invalidValueLength", { min: MIN_VALUE_LENGTH, max: MAX_VALUE_LENGTH }),
    );
  }
  if (!VALUE_PATTERN.test(value) || value !== value.trim()) {
    throw ApiError.unprocessable(t("invalidValueCharacters"));
  }
  if (!isEncryptionConfigured()) throw ApiError.unprocessable(t("encryptionUnavailable"));
  const encrypted = encryptSecret(value);
  return {
    secretCiphertext: encrypted.ciphertext,
    secretIv: encrypted.iv,
    secretTag: encrypted.tag,
  };
}

/**
 * Which automations refer to each name, in the published version or the draft.
 * With `history`, every stored version counts too: rollback and replay use them.
 */
async function loadUsage(workspaceId: string, options: { history?: boolean } = {}) {
  const definitions = await db
    .select({
      id: workflowDefinitions.id,
      name: workflowDefinitions.name,
      publishedAt: workflowDefinitions.publishedAt,
      publishedVersionId: workflowDefinitions.publishedVersionId,
      actions: workflowDefinitions.actions,
    })
    .from(workflowDefinitions)
    .where(
      and(
        eq(workflowDefinitions.workspaceId, workspaceId),
        isNull(workflowDefinitions.deletedAt),
      ),
    )
    .orderBy(asc(workflowDefinitions.name));
  const usage = new Map<string, Map<string, SecretUsage>>();
  if (definitions.length === 0) return usage;

  const ids = definitions.map((definition) => definition.id);
  const publishedIds = definitions.flatMap((definition) =>
    definition.publishedVersionId ? [definition.publishedVersionId] : [],
  );
  const drafts = await db
    .select({ workflowId: workflowDrafts.workflowId, graph: workflowDrafts.graph })
    .from(workflowDrafts)
    .where(
      and(
        eq(workflowDrafts.workspaceId, workspaceId),
        inArray(workflowDrafts.workflowId, ids),
      ),
    );
  const versions =
    options.history || publishedIds.length > 0
      ? await db
          .select({
            workflowId: workflowDefinitionVersions.workflowId,
            graph: workflowDefinitionVersions.graph,
            actions: workflowDefinitionVersions.actions,
          })
          .from(workflowDefinitionVersions)
          .where(
            and(
              eq(workflowDefinitionVersions.workspaceId, workspaceId),
              options.history
                ? inArray(workflowDefinitionVersions.workflowId, ids)
                : inArray(workflowDefinitionVersions.id, publishedIds),
            ),
          )
      : [];

  const namesIn = (stored: { graph: unknown; actions?: unknown }) => {
    const graph = workflowGraphV2Schema.safeParse(stored.graph);
    return graph.success
      ? secretNamesInGraph(graph.data)
      : secretNamesInActions(stored.actions);
  };
  const byId = new Map(definitions.map((definition) => [definition.id, definition]));
  const add = (workflowId: string, names: Set<string>, where: "published" | "draft") => {
    const definition = byId.get(workflowId);
    if (!definition) return;
    for (const name of names) {
      const perWorkflow = usage.get(name) ?? new Map<string, SecretUsage>();
      const entry = perWorkflow.get(workflowId) ?? {
        workflowId,
        workflowName: definition.name,
        published: false,
        draft: false,
      };
      entry[where] = true;
      perWorkflow.set(workflowId, entry);
      usage.set(name, perWorkflow);
    }
  };

  for (const draft of drafts) add(draft.workflowId, namesIn(draft), "draft");
  for (const version of versions) add(version.workflowId, namesIn(version), "published");
  // Automations published before versions existed run from the definition row.
  for (const definition of definitions) {
    if (definition.publishedAt && !definition.publishedVersionId) {
      add(definition.id, secretNamesInActions(definition.actions), "published");
    }
  }
  return usage;
}

function usedBy(usage: Awaited<ReturnType<typeof loadUsage>>, name: string) {
  return [...(usage.get(name)?.values() ?? [])];
}

export async function listSecrets(actor: Actor): Promise<SecretSummary[]> {
  await assertManages(actor);
  const [rows, usage] = await Promise.all([
    db
      .select({
        id: workspaceSecrets.id,
        name: workspaceSecrets.name,
        description: workspaceSecrets.description,
        createdByName: user.name,
        updatedAt: workspaceSecrets.updatedAt,
      })
      .from(workspaceSecrets)
      .leftJoin(user, eq(user.id, workspaceSecrets.createdById))
      .where(eq(workspaceSecrets.workspaceId, actor.workspaceId))
      .orderBy(asc(workspaceSecrets.name)),
    loadUsage(actor.workspaceId),
  ]);
  return rows.map((row) => ({
    ...row,
    updatedAt: row.updatedAt.toISOString(),
    usedBy: usedBy(usage, row.name),
  }));
}

async function audit(
  actor: Actor,
  action: "created" | "replaced" | "updated" | "deleted",
  secretId: string,
  metadata: Record<string, unknown>,
) {
  await logAuditEvent({
    workspaceId: actor.workspaceId,
    actorId: actor.actorId,
    action: `automation_secret.${action}`,
    resourceType: "workspace_secret",
    resourceId: secretId,
    metadata,
    severity: action === "created" ? "info" : "warning",
  });
}

export async function createSecret(
  actor: Actor,
  input: { name: string; description?: string | null; value: string },
): Promise<{ id: string }> {
  await assertMayWrite(actor);
  const name = await checkName(input.name.trim());
  const description = await checkDescription(input.description);
  const encrypted = await encryptValue(input.value);
  const now = new Date();
  const [row] = await db
    .insert(workspaceSecrets)
    .values({
      workspaceId: actor.workspaceId,
      name,
      description,
      ...encrypted,
      createdById: actor.actorId,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: workspaceSecrets.id });
  if (!row) {
    const t = await translator();
    throw ApiError.conflict(t("nameTaken"));
  }
  await audit(actor, "created", row.id, { name });
  return row;
}

async function loadSecret(workspaceId: string, id: string) {
  const [row] = await db
    .select({ name: workspaceSecrets.name })
    .from(workspaceSecrets)
    .where(and(eq(workspaceSecrets.workspaceId, workspaceId), eq(workspaceSecrets.id, id)))
    .limit(1);
  if (!row) {
    const t = await translator();
    throw ApiError.notFound(t("notFound"));
  }
  return row;
}

/** Matches the row only while it is still the version the caller saw. */
function unchanged(workspaceId: string, id: string, expectedUpdatedAt: string) {
  return and(
    eq(workspaceSecrets.workspaceId, workspaceId),
    eq(workspaceSecrets.id, id),
    sql`date_trunc('milliseconds', ${workspaceSecrets.updatedAt}) = ${expectedUpdatedAt}::timestamptz`,
  );
}

function nextVersion(expectedUpdatedAt: string) {
  return new Date(Math.max(Date.now(), Date.parse(expectedUpdatedAt) + 1));
}

async function changedElsewhere() {
  const t = await translator();
  return ApiError.conflict(t("changedElsewhere"));
}

async function checkVersion(expectedUpdatedAt: string) {
  if (Number.isNaN(Date.parse(expectedUpdatedAt))) throw await changedElsewhere();
}

export async function replaceSecretValue(
  actor: Actor,
  input: { id: string; value: string; expectedUpdatedAt: string },
): Promise<void> {
  await assertMayWrite(actor);
  await checkVersion(input.expectedUpdatedAt);
  const { name } = await loadSecret(actor.workspaceId, input.id);
  const encrypted = await encryptValue(input.value);
  const updated = await db
    .update(workspaceSecrets)
    .set({ ...encrypted, updatedAt: nextVersion(input.expectedUpdatedAt) })
    .where(unchanged(actor.workspaceId, input.id, input.expectedUpdatedAt))
    .returning({ id: workspaceSecrets.id });
  if (updated.length === 0) throw await changedElsewhere();
  await audit(actor, "replaced", input.id, { name });
}

/** Rename or describe. A name any stored version refers to cannot change. */
export async function updateSecret(
  actor: Actor,
  input: { id: string; name: string; description?: string | null; expectedUpdatedAt: string },
): Promise<void> {
  await assertMayWrite(actor);
  await checkVersion(input.expectedUpdatedAt);
  const current = await loadSecret(actor.workspaceId, input.id);
  const name = await checkName(input.name.trim());
  const description = await checkDescription(input.description);
  const t = await translator();
  if (name !== current.name) {
    const references = usedBy(await loadUsage(actor.workspaceId, { history: true }), current.name);
    if (references.length > 0) {
      throw ApiError.conflict(
        t("renameInUse", { names: references.map((item) => item.workflowName).join(", ") }),
      );
    }
    const [taken] = await db
      .select({ id: workspaceSecrets.id })
      .from(workspaceSecrets)
      .where(
        and(
          eq(workspaceSecrets.workspaceId, actor.workspaceId),
          eq(workspaceSecrets.name, name),
        ),
      )
      .limit(1);
    if (taken) throw ApiError.conflict(t("nameTaken"));
  }
  const updated = await db
    .update(workspaceSecrets)
    .set({ name, description, updatedAt: nextVersion(input.expectedUpdatedAt) })
    .where(unchanged(actor.workspaceId, input.id, input.expectedUpdatedAt))
    .returning({ id: workspaceSecrets.id });
  if (updated.length === 0) throw await changedElsewhere();
  await audit(actor, "updated", input.id, {
    name,
    ...(name !== current.name ? { previousName: current.name } : {}),
  });
}

export async function listSecretUsage(actor: Actor, id: string): Promise<SecretUsage[]> {
  await assertManages(actor);
  const { name } = await loadSecret(actor.workspaceId, id);
  return usedBy(await loadUsage(actor.workspaceId), name);
}

/**
 * Delete once the caller has seen every automation that will lose the secret.
 * The list is recomputed here; an automation added since the preview refuses.
 */
export async function deleteSecret(
  actor: Actor,
  input: { id: string; expectedUpdatedAt: string; acknowledgedWorkflowIds: string[] },
): Promise<void> {
  await assertMayWrite(actor);
  await checkVersion(input.expectedUpdatedAt);
  const { name } = await loadSecret(actor.workspaceId, input.id);
  const affected = usedBy(await loadUsage(actor.workspaceId), name);
  const seen = new Set(input.acknowledgedWorkflowIds);
  if (affected.some((item) => !seen.has(item.workflowId))) throw await changedElsewhere();
  const deleted = await db
    .delete(workspaceSecrets)
    .where(unchanged(actor.workspaceId, input.id, input.expectedUpdatedAt))
    .returning({ id: workspaceSecrets.id });
  if (deleted.length === 0) throw await changedElsewhere();
  await audit(actor, "deleted", input.id, { name, affectedAutomations: affected.length });
}
