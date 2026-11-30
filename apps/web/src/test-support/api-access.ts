import { PERMISSIONS, unrestrictedRoleScope } from "@/features/workspaces/permissions";

/**
 * The `access` of an `ApiKeyContext` for route tests that mock
 * `authenticateApiKey`: an unrestricted member holding every permission.
 */
export function testApiAccess(workspaceId = "ws-1", userId = "user-1") {
  return {
    workspaceId,
    userId,
    permissions: [...PERMISSIONS],
    scope: unrestrictedRoleScope(),
  };
}
