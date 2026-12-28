import "server-only";

import { eq } from "drizzle-orm";

import { isDemoMode } from "@harly/config";
import {
  ApiError,
  hashApiKey,
  isApiScope,
  LEGACY_SCOPE_ALIASES,
  parseApiKey,
  type ApiKeyType,
  type ApiScope,
} from "@harly/api";
import { db, apiKeys } from "@harly/db";
import { keepAlive } from "@harly/db/background";
import { API_SCOPE_PERMISSION } from "@/features/developers/api-key-permissions";
import {
  resolveActorAccess,
  type ActorAccess,
} from "@/features/workspaces/actor-access";
import {
  operationPermission,
  type OperationKey,
} from "@/features/workspaces/operation-permissions";
import { unrestrictedRoleScope } from "@/features/workspaces/permissions";
import {
  enforceRateLimit,
  rateLimitResultFromError,
  type RateLimitResult,
} from "@/server/api/ratelimit";

export type ApiKeyContext = {
  workspaceId: string;
  keyId: string;
  createdById: string | null;
  type: ApiKeyType;
  environment: "live" | "test";
  scopes: ApiScope[];
  /**
   * The member the key acts as: its creator, with the permissions and role
   * scope they hold right now. A secret key can do only what both its scopes
   * and this member allow; a publishable key is public, so its scope is
   * unrestricted (it only ever reaches public jobs and applying).
   */
  access: ActorAccess;
  rateLimit: RateLimitResult;
};

const requestRateLimits = new WeakMap<Request, RateLimitResult>();

/** Quota consumed while authenticating this request, for transport headers. */
export function getRequestRateLimit(request: Request): RateLimitResult | null {
  return requestRateLimits.get(request) ?? null;
}

const LAST_USED_THROTTLE_MS = 60_000;

// Per-key budget so a single API key can't abuse the developer API (F2-07).
const API_KEY_RATE_LIMIT = 1000;
/** Public demo: ~1 req/sec average over the window — enough to try the API. */
const DEMO_API_KEY_RATE_LIMIT = 120;
const API_KEY_RATE_WINDOW_MS = 10 * 60_000;

export function hasApiScope(
  scopes: readonly ApiScope[],
  requiredScope: ApiScope,
): boolean {
  if (scopes.includes(requiredScope)) return true;
  // `webhooks:manage` predates split read/write scopes. Keep existing keys
  // working while new integrations can request least-privilege scopes.
  if (
    (requiredScope === "webhooks:read" || requiredScope === "webhooks:write") &&
    scopes.includes("webhooks:manage")
  ) {
    return true;
  }
  // Finer scopes split out of an umbrella scope: keys that only hold the
  // umbrella keep their old reach.
  return (LEGACY_SCOPE_ALIASES[requiredScope] ?? []).some((alias) =>
    scopes.includes(alias),
  );
}

/** Pull the presented key from the standard places. */
function extractKey(
  request: Request,
): { raw: string; fromQuery: boolean } | null {
  const auth = request.headers.get("authorization");
  if (auth?.startsWith("Bearer ")) {
    return { raw: auth.slice(7).trim(), fromQuery: false };
  }
  const headerKey = request.headers.get("x-api-key");
  if (headerKey) {
    return { raw: headerKey.trim(), fromQuery: false };
  }
  // Publishable keys may travel as a query param (the embed widget runs in the
  // browser and can't always set headers on a cross-origin GET).
  const url = new URL(request.url);
  const pk = url.searchParams.get("pk");
  if (pk) {
    return { raw: pk.trim(), fromQuery: true };
  }
  return null;
}

/**
 * What a stored key may do right now: not revoked or expired, its creator still
 * an active member, and (optionally) both holding `requiredScope`.
 */
export async function resolveStoredKey(
  row: typeof apiKeys.$inferSelect,
  requiredScope?: ApiScope,
): Promise<{ type: ApiKeyType; scopes: ApiScope[]; access: ActorAccess }> {
  if (row.revokedAt) {
    throw ApiError.unauthorized("This API key has been revoked.");
  }
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) {
    throw ApiError.unauthorized("This API key has expired.");
  }

  // A key acts for the member who created it. Once that person is removed or
  // deactivated the key stops working, like a SCIM-deprovisioned account. A key
  // whose creator account no longer exists (created_by_id set to null) is
  // treated the same way. Their role is read on every request, so a demotion or
  // a narrower role scope applies to existing keys immediately.
  const creatorAccess = row.createdById
    ? await resolveActorAccess(row.workspaceId, row.createdById)
    : null;
  if (!creatorAccess) {
    throw ApiError.unauthorized(
      "This API key's creator is no longer an active member of the workspace.",
    );
  }
  const keyType = row.type as ApiKeyType;
  const access: ActorAccess =
    keyType === "publishable"
      ? { ...creatorAccess, scope: unrestrictedRoleScope() }
      : creatorAccess;

  const scopes = (Array.isArray(row.scopes) ? row.scopes : []).filter(
    (value): value is ApiScope =>
      typeof value === "string" && isApiScope(value),
  );

  if (requiredScope) {
    assertKeyScope({ type: keyType, scopes, access }, requiredScope);
  }

  return { type: keyType, scopes, access };
}

/**
 * Authenticate an API key and (optionally) assert a required scope.
 *
 * Secret keys (sk_) must be sent in a header , never accepted from the query
 * string to avoid leaking them into logs / referrers. Publishable keys (pk_)
 * are accepted from either.
 */
export async function authenticateApiKey(
  request: Request,
  requiredScope?: ApiScope,
): Promise<ApiKeyContext> {
  const presented = extractKey(request);
  if (!presented) {
    throw ApiError.unauthorized("Missing API key.");
  }

  const meta = parseApiKey(presented.raw);
  if (!meta) {
    throw ApiError.unauthorized("Malformed API key.");
  }

  if (meta.type === "secret" && presented.fromQuery) {
    throw ApiError.unauthorized(
      "Secret keys must be sent in the Authorization header, not the URL.",
    );
  }

  const [row] = await db
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.hashedKey, hashApiKey(presented.raw)))
    .limit(1);

  if (!row) {
    throw ApiError.unauthorized("Invalid API key.");
  }
  const { type: keyType, scopes, access } = await resolveStoredKey(row, requiredScope);

  // Per-key rate limit (F2-07): each key gets its own budget, enforced before
  // any work is done. This is what the in-memory limiter on public routes
  // didn't cover for authenticated API keys.
  let rateLimit: RateLimitResult;
  try {
    // Tighter budget on the public demo so one shared workspace can't be
    // hammered via minted API keys between resets.
    const limit = isDemoMode() ? DEMO_API_KEY_RATE_LIMIT : API_KEY_RATE_LIMIT;
    rateLimit = await enforceRateLimit(`apikey:${row.id}`, {
      limit,
      windowMs: API_KEY_RATE_WINDOW_MS,
    });
  } catch (error) {
    const exhausted = rateLimitResultFromError(error);
    if (exhausted) requestRateLimits.set(request, exhausted);
    throw error;
  }
  requestRateLimits.set(request, rateLimit);

  // Throttled last-used stamp; fire-and-forget so it never blocks the request.
  if (
    !row.lastUsedAt ||
    Date.now() - row.lastUsedAt.getTime() > LAST_USED_THROTTLE_MS
  ) {
    keepAlive(db
      .update(apiKeys)
      .set({ lastUsedAt: new Date() })
      .where(eq(apiKeys.id, row.id))
      .catch(() => undefined), "database write");
  }

  return {
    workspaceId: row.workspaceId,
    keyId: row.id,
    createdById: row.createdById,
    type: keyType,
    environment: row.environment as "live" | "test",
    scopes,
    access,
    rateLimit,
  };
}

/** Extra guidance for scopes that were split out of broader ones. */
const SCOPE_HINTS: Partial<Record<ApiScope, string>> = {
  "candidates:delete":
    " Deleting a candidate no longer comes with `candidates:write`; create a key with `candidates:delete` for it.",
};

/**
 * A key may use a scope only when it holds it AND its creator still holds the
 * permission that scope stands for (`API_SCOPE_PERMISSION`). Publishable keys
 * are public and skip the creator check.
 */
function assertKeyScope(
  key: Pick<ApiKeyContext, "type" | "scopes" | "access">,
  scope: ApiScope,
): void {
  if (!hasApiScope(key.scopes, scope)) {
    throw ApiError.forbidden(
      `This key is missing the \`${scope}\` scope.${SCOPE_HINTS[scope] ?? ""}`,
    );
  }
  if (
    key.type === "secret" &&
    !key.access.permissions.includes(API_SCOPE_PERMISSION[scope])
  ) {
    throw ApiError.forbidden(
      `The member who created this key no longer holds the \`${API_SCOPE_PERMISSION[scope]}\` permission that the \`${scope}\` scope needs.`,
    );
  }
}

/** Assert a scope on an already-authenticated context. */
export function requireScope(context: ApiKeyContext, scope: ApiScope): void {
  assertKeyScope(context, scope);
}

/**
 * An operation needs the permission the shared table (`OPERATION_PERMISSIONS`)
 * lists for it, held by the key's creator right now, whatever scope the key
 * holds. Publishable keys are public and skip the creator check.
 */
export function requireOperation(
  context: Pick<ApiKeyContext, "type" | "access">,
  operation: OperationKey,
): void {
  const permission = operationPermission(operation);
  if (context.type === "secret" && !context.access.permissions.includes(permission)) {
    throw ApiError.forbidden(
      `The member who created this key no longer holds the \`${permission}\` permission this operation needs.`,
    );
  }
}
