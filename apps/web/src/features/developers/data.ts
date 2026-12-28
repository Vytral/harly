import "server-only";

import { and, desc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";

import {
  ApiError,
  allowedScopesForType,
  type ApiScope,
  generateApiKey,
  generateWebhookSecret,
  type ApiKeyType,
} from "@harly/api";
import {
  db,
  apiKeys,
  jobs,
  webhookDeliveries,
  webhookDeliveryAttempts,
  webhookEndpoints,
  type ApiKey,
  type WebhookDelivery,
  type WebhookEndpoint,
} from "@harly/db";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { hasApiScope, type ApiKeyContext } from "@/server/api/auth";
import { encryptSecret } from "@/lib/crypto";
import { validateWebhookUrl } from "@/lib/ssrf";
import { isWebhookEvent, type WebhookEvent } from "@/server/webhooks/events";
import { normalizeFilters, type WebhookFilters } from "@/server/webhooks/filters";

import { WebhookRefusal } from "./webhook-refusal";

/**
 * Developer-platform data layer: API keys + webhook endpoints, scoped by
 * workspace. Shared by the dashboard Settings → Developers UI and the REST API.
 */

// ----- Access control ------------------------------------------------------

/**
 * Who is calling a mutating or secret-bearing function here. REST routes pass
 * the authenticated API key (`auth`); dashboard server actions pass nothing and
 * are checked against the signed-in member's `integrations:manage` permission.
 * A caller that is neither fails closed, so a new call site cannot forget it.
 */
export type DeveloperCaller = Pick<
  ApiKeyContext,
  "workspaceId" | "type" | "scopes"
>;

export async function assertDeveloperAccess(
  workspaceId: string,
  apiScope: ApiScope,
  caller?: DeveloperCaller,
): Promise<void> {
  if (caller) {
    if (caller.workspaceId !== workspaceId) {
      throw ApiError.forbidden("This key does not belong to this workspace.");
    }
    if (apiScope.startsWith("api_keys:") && caller.type !== "secret") {
      throw ApiError.forbidden("API key management requires a secret API key.");
    }
    if (!hasApiScope(caller.scopes, apiScope)) {
      throw ApiError.forbidden(`This key is missing the \`${apiScope}\` scope.`);
    }
    return;
  }
  let context: Awaited<ReturnType<typeof requirePermission>>;
  try {
    context = await requirePermission("integrations:manage");
  } catch {
    throw ApiError.forbidden("You do not have permission to manage developer settings.");
  }
  if (context.organization.id !== workspaceId) {
    throw ApiError.forbidden("You do not have permission to manage developer settings.");
  }
}

// ----- API keys ------------------------------------------------------------

export function serializeApiKey(key: ApiKey) {
  return {
    id: key.id,
    name: key.name,
    type: key.type,
    environment: key.environment,
    prefix: key.prefix,
    last4: key.last4,
    scopes: key.scopes as string[],
    lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
    expiresAt: key.expiresAt?.toISOString() ?? null,
    revokedAt: key.revokedAt?.toISOString() ?? null,
    createdAt: key.createdAt.toISOString(),
  };
}

export async function listApiKeys(workspaceId: string): Promise<ApiKey[]> {
  return db
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.workspaceId, workspaceId))
    .orderBy(desc(apiKeys.createdAt));
}

export async function createApiKey(input: {
  workspaceId: string;
  name: string;
  type: ApiKeyType;
  scopes: string[];
  environment?: "live" | "test";
  createdById?: string | null;
  expiresAt?: Date | null;
  caller?: DeveloperCaller;
}): Promise<{ key: ApiKey; raw: string }> {
  await assertDeveloperAccess(input.workspaceId, "api_keys:write", input.caller);
  const scopes = allowedScopesForType(input.type, input.scopes);
  if (scopes.length === 0) {
    throw ApiError.badRequest("At least one valid scope is required.");
  }

  const generated = generateApiKey({
    type: input.type,
    environment: input.environment,
  });
  const [row] = await db
    .insert(apiKeys)
    .values({
      workspaceId: input.workspaceId,
      name: input.name,
      type: generated.type,
      environment: generated.environment,
      prefix: generated.prefix,
      last4: generated.last4,
      hashedKey: generated.hashedKey,
      scopes,
      createdById: input.createdById ?? null,
      expiresAt: input.expiresAt ?? null,
    })
    .returning();

  return { key: row, raw: generated.raw };
}

export async function revokeApiKey(input: {
  workspaceId: string;
  keyId: string;
  caller?: DeveloperCaller;
}): Promise<void> {
  await assertDeveloperAccess(input.workspaceId, "api_keys:write", input.caller);
  const [row] = await db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(apiKeys.id, input.keyId),
        eq(apiKeys.workspaceId, input.workspaceId),
      ),
    )
    .returning({ id: apiKeys.id });
  if (!row) throw ApiError.notFound("API key not found.");
}

// ----- Webhook endpoints ---------------------------------------------------

export function serializeWebhookEndpoint(endpoint: WebhookEndpoint) {
  return {
    id: endpoint.id,
    url: endpoint.url,
    description: endpoint.description,
    events: endpoint.events as string[],
    enabled: endpoint.enabled,
    filters: endpoint.filters ?? null,
    pausedAt: endpoint.pausedAt?.toISOString() ?? null,
    /** When the outgoing secret stops signing; null outside a rotation. */
    secretSwitchAt:
      endpoint.secretSwitchAt && endpoint.secretSwitchAt > new Date()
        ? endpoint.secretSwitchAt.toISOString()
        : null,
    createdAt: endpoint.createdAt.toISOString(),
  };
}

/** Most recent delivery attempt for an endpoint, or null if never triggered. */
export async function getLastWebhookDelivery(input: {
  workspaceId: string;
  endpointId: string;
}) {
  const [delivery] = await db
    .select()
    .from(webhookDeliveries)
    .where(
      and(
        eq(webhookDeliveries.workspaceId, input.workspaceId),
        eq(webhookDeliveries.endpointId, input.endpointId),
      ),
    )
    .orderBy(desc(webhookDeliveries.createdAt))
    .limit(1);
  return delivery ? serializeDelivery(delivery) : null;
}

function validateEvents(events: string[]): WebhookEvent[] {
  const valid = events.filter(isWebhookEvent);
  if (valid.length === 0) {
    throw ApiError.badRequest("Subscribe to at least one valid event.");
  }
  return valid;
}

/** Jobs chosen as a filter must be the workspace's own. */
async function validateFilters(workspaceId: string, filters: WebhookFilters | null) {
  const normalized = normalizeFilters(filters);
  const asked = filters?.jobIds?.length ?? 0;
  if (!asked) return normalized;
  const found = normalized?.jobIds
    ? await db
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(eq(jobs.workspaceId, workspaceId), inArray(jobs.id, normalized.jobIds)))
    : [];
  if (found.length !== new Set(filters!.jobIds).size) {
    throw new WebhookRefusal("unknownJob", ApiError.unprocessable("A job in the filter does not exist."));
  }
  return normalized;
}

export async function listWebhookEndpoints(
  workspaceId: string,
): Promise<WebhookEndpoint[]> {
  return db
    .select()
    .from(webhookEndpoints)
    .where(eq(webhookEndpoints.workspaceId, workspaceId))
    .orderBy(desc(webhookEndpoints.createdAt));
}

export async function createWebhookEndpoint(input: {
  workspaceId: string;
  url: string;
  events: string[];
  description?: string | null;
  filters?: WebhookFilters | null;
  createdById?: string | null;
  caller?: DeveloperCaller;
}): Promise<{ endpoint: WebhookEndpoint; secret: string }> {
  await assertDeveloperAccess(input.workspaceId, "webhooks:write", input.caller);
  await validateWebhookUrl(input.url).catch((error) => {
    throw ApiError.badRequest(
      error instanceof Error ? error.message : "Invalid webhook URL.",
    );
  });
  const events = validateEvents(input.events);
  const filters = await validateFilters(input.workspaceId, input.filters ?? null);
  const secret = generateWebhookSecret();
  const enc = encryptSecret(secret);

  const [endpoint] = await db
    .insert(webhookEndpoints)
    .values({
      workspaceId: input.workspaceId,
      url: input.url,
      description: input.description ?? null,
      secretCiphertext: enc.ciphertext,
      secretIv: enc.iv,
      secretTag: enc.tag,
      events,
      filters,
      createdById: input.createdById ?? null,
    })
    .returning();

  return { endpoint, secret };
}

export async function updateWebhookEndpoint(input: {
  workspaceId: string;
  id: string;
  patch: {
    url?: string;
    events?: string[];
    enabled?: boolean;
    description?: string | null;
    filters?: WebhookFilters | null;
    /** Paused: events still queue and nothing is sent until resumed. */
    paused?: boolean;
  };
  caller?: DeveloperCaller;
}): Promise<WebhookEndpoint> {
  await assertDeveloperAccess(input.workspaceId, "webhooks:write", input.caller);
  const set: Partial<typeof webhookEndpoints.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (input.patch.url !== undefined) {
    await validateWebhookUrl(input.patch.url).catch((error) => {
      throw ApiError.badRequest(
        error instanceof Error ? error.message : "Invalid webhook URL.",
      );
    });
    set.url = input.patch.url;
  }
  if (input.patch.events !== undefined)
    set.events = validateEvents(input.patch.events);
  if (input.patch.enabled !== undefined) set.enabled = input.patch.enabled;
  if (input.patch.description !== undefined)
    set.description = input.patch.description;
  if (input.patch.filters !== undefined)
    set.filters = await validateFilters(input.workspaceId, input.patch.filters);

  const paused =
    input.patch.paused === undefined
      ? {}
      : {
          pausedAt: input.patch.paused
            ? sql`coalesce(${webhookEndpoints.pausedAt}, now())`
            : null,
        };

  const [endpoint] = await db
    .update(webhookEndpoints)
    .set({ ...set, ...paused })
    .where(
      and(
        eq(webhookEndpoints.id, input.id),
        eq(webhookEndpoints.workspaceId, input.workspaceId),
      ),
    )
    .returning();
  if (!endpoint) throw ApiError.notFound("Webhook endpoint not found.");
  return endpoint;
}

export const DEFAULT_ROTATION_OVERLAP_HOURS = 24;
export const MAX_ROTATION_OVERLAP_HOURS = 168;

/**
 * A new signing secret, shown once. With an overlap the outgoing one keeps
 * signing until the switch; with none it stops at once. A rotation that is
 * still overlapping has to finish first, so a repeated request cannot replace a
 * secret the receiver may already hold.
 */
export async function rotateWebhookSecret(input: {
  workspaceId: string;
  id: string;
  overlapHours?: number;
  caller?: DeveloperCaller;
}): Promise<{ endpoint: WebhookEndpoint; secret: string }> {
  await assertDeveloperAccess(input.workspaceId, "webhooks:write", input.caller);
  const hours = input.overlapHours ?? DEFAULT_ROTATION_OVERLAP_HOURS;
  if (!Number.isInteger(hours) || hours < 0 || hours > MAX_ROTATION_OVERLAP_HOURS) {
    throw ApiError.badRequest("The overlap must be between 0 and 168 hours.");
  }
  const secret = generateWebhookSecret();
  const enc = encryptSecret(secret);
  const own = and(
    eq(webhookEndpoints.id, input.id),
    eq(webhookEndpoints.workspaceId, input.workspaceId),
  );
  const [endpoint] = await db
    .update(webhookEndpoints)
    .set({
      secretCiphertext: enc.ciphertext,
      secretIv: enc.iv,
      secretTag: enc.tag,
      // The right-hand side of an update reads the row as it was.
      previousSecretCiphertext: hours ? sql`${webhookEndpoints.secretCiphertext}` : null,
      previousSecretIv: hours ? sql`${webhookEndpoints.secretIv}` : null,
      previousSecretTag: hours ? sql`${webhookEndpoints.secretTag}` : null,
      secretSwitchAt: hours ? new Date(Date.now() + hours * 3_600_000) : null,
      updatedAt: new Date(),
    })
    .where(
      hours
        ? and(own, or(isNull(webhookEndpoints.secretSwitchAt), lte(webhookEndpoints.secretSwitchAt, new Date())))
        : own,
    )
    .returning();
  if (endpoint) return { endpoint, secret };
  await getWebhookEndpoint(input);
  throw new WebhookRefusal(
    "rotationInProgress",
    ApiError.conflict("A rotation is still in progress. Retire the old secret first."),
  );
}

/** Ends an overlap now: only the new secret signs from here on. */
export async function finishWebhookSecretRotation(input: {
  workspaceId: string;
  id: string;
  caller?: DeveloperCaller;
}): Promise<void> {
  await assertDeveloperAccess(input.workspaceId, "webhooks:write", input.caller);
  const [row] = await db
    .update(webhookEndpoints)
    .set({
      previousSecretCiphertext: null,
      previousSecretIv: null,
      previousSecretTag: null,
      secretSwitchAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(webhookEndpoints.id, input.id),
        eq(webhookEndpoints.workspaceId, input.workspaceId),
      ),
    )
    .returning({ id: webhookEndpoints.id });
  if (!row) throw ApiError.notFound("Webhook endpoint not found.");
}

export async function deleteWebhookEndpoint(input: {
  workspaceId: string;
  id: string;
  caller?: DeveloperCaller;
}): Promise<void> {
  await assertDeveloperAccess(input.workspaceId, "webhooks:write", input.caller);
  const [row] = await db
    .delete(webhookEndpoints)
    .where(
      and(
        eq(webhookEndpoints.id, input.id),
        eq(webhookEndpoints.workspaceId, input.workspaceId),
      ),
    )
    .returning({ id: webhookEndpoints.id });
  if (!row) throw ApiError.notFound("Webhook endpoint not found.");
}

export async function getWebhookEndpoint(input: {
  workspaceId: string;
  id: string;
}): Promise<WebhookEndpoint> {
  const [endpoint] = await db
    .select()
    .from(webhookEndpoints)
    .where(
      and(
        eq(webhookEndpoints.id, input.id),
        eq(webhookEndpoints.workspaceId, input.workspaceId),
      ),
    )
    .limit(1);
  if (!endpoint) throw ApiError.notFound("Webhook endpoint not found.");
  return endpoint;
}

export function serializeDelivery(delivery: WebhookDelivery) {
  return {
    id: delivery.id,
    event: delivery.event,
    status: delivery.status,
    attempts: delivery.attempts,
    responseStatus: delivery.responseStatus,
    lastError: delivery.lastError,
    nextRetryAt: delivery.nextRetryAt?.toISOString() ?? null,
    deliveredAt: delivery.deliveredAt?.toISOString() ?? null,
    deadLetteredAt: delivery.deadLetteredAt?.toISOString() ?? null,
    replayOfId: delivery.replayOfId,
    createdAt: delivery.createdAt.toISOString(),
  };
}

export const WEBHOOK_DELIVERY_STATUSES = [
  "pending",
  "processing",
  "success",
  "failed",
  "dead_letter",
] as const;

export type WebhookDeliveryStatus =
  (typeof WEBHOOK_DELIVERY_STATUSES)[number];

export async function listWebhookDeliveries(input: {
  workspaceId: string;
  endpointId: string;
  limit?: number;
  status?: WebhookDeliveryStatus;
  caller?: DeveloperCaller;
}): Promise<WebhookDelivery[]> {
  await assertDeveloperAccess(input.workspaceId, "webhooks:read", input.caller);
  return db
    .select()
    .from(webhookDeliveries)
    .where(
      and(
        eq(webhookDeliveries.workspaceId, input.workspaceId),
        eq(webhookDeliveries.endpointId, input.endpointId),
        input.status ? eq(webhookDeliveries.status, input.status) : undefined,
      ),
    )
    .orderBy(desc(webhookDeliveries.createdAt))
    .limit(input.limit ?? 20);
}

export async function listWebhookDeliveryAttempts(input: {
  workspaceId: string;
  endpointId: string;
  deliveryId: string;
  caller?: DeveloperCaller;
}) {
  await assertDeveloperAccess(input.workspaceId, "webhooks:read", input.caller);
  await getWebhookEndpoint({ workspaceId: input.workspaceId, id: input.endpointId });
  return db.select().from(webhookDeliveryAttempts).innerJoin(webhookDeliveries, eq(webhookDeliveries.id, webhookDeliveryAttempts.deliveryId)).where(and(eq(webhookDeliveryAttempts.workspaceId, input.workspaceId), eq(webhookDeliveries.endpointId, input.endpointId), eq(webhookDeliveryAttempts.deliveryId, input.deliveryId))).orderBy(webhookDeliveryAttempts.attempt);
}
