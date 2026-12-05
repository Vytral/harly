import { ApiError } from "@harly/api";

import { listApiKeys, revokeApiKey } from "@/features/developers/data";
import { type ApiKeyContext } from "@/server/api/auth";
import { buildRouteHandler } from "@/server/api/contracts";
import { deleteApiKeyContract } from "@/server/api/contracts/api-keys";
import { canRotateApiKeyScopes } from "@/server/api/key-scope";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

function requireSecretKey(context: ApiKeyContext): void {
  if (context.type !== "secret") {
    throw ApiError.forbidden("API key management requires a secret API key.");
  }
}

export const DELETE = withApi(
  buildRouteHandler(deleteApiKeyContract, async ({ params, auth }) => {
    requireSecretKey(auth);
    // Same scope hierarchy as rotation: a narrower key must not be able to
    // revoke (and so disrupt) a broader one.
    const existing = (await listApiKeys(auth.workspaceId)).find(
      (key) => key.id === params.id,
    );
    if (!existing) throw ApiError.notFound("API key not found.");
    const existingScopes = Array.isArray(existing.scopes)
      ? (existing.scopes as string[])
      : [];
    if (!canRotateApiKeyScopes(existingScopes, auth.scopes as readonly string[])) {
      throw ApiError.forbidden(
        "You cannot revoke an API key with broader scopes.",
      );
    }
    await revokeApiKey({ caller: auth, workspaceId: auth.workspaceId, keyId: params.id });
    return apiOk({ deleted: true });
  }),
);
