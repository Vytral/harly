import "server-only";

import { ApiError } from "@harly/api";

import { actorHasPermission } from "@/features/search/scope";
import { hasApiScope, type ApiKeyContext } from "@/server/api/auth";

/** A key acts as its creator: their permissions and job scope, as of now. */
export function schedulingContext(auth: ApiKeyContext) {
  if (!auth.createdById) {
    throw ApiError.conflict("This API key has no active creator and cannot manage invitations.");
  }
  return { workspaceId: auth.workspaceId, actorUserId: auth.createdById };
}

export const linkAccess = (auth: ApiKeyContext) => ({
  withLink: hasApiScope(auth.scopes, "interviews:write") && actorHasPermission(auth.access, "interviews:manage"),
});
