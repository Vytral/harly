import "server-only";

import { and, eq } from "drizzle-orm";

import { customRoles, db, member } from "@harly/db";

import {
  BUILTIN_ROLE_PERMISSIONS,
  PERMISSIONS,
  isBuiltinRole,
  roleIsAllPowerful,
  withLegacyRoleDefaults,
  type BuiltinRole,
  type Permission,
} from "@/features/workspaces/permissions";

/**
 * Permission lookups that read the database alone, never the request session,
 * so services that run without one (REST handlers, workers, tests) can use them.
 */

/**
 * Resolve the permission set for a role key within a workspace.
 *
 * Owner is always all-powerful. For everyone else (built-in or custom), a row
 * in `custom_roles` keyed by the role wins , that's how built-in roles get
 * tuned. With no override, built-ins fall back to their code defaults.
 */
export async function getRolePermissions(
  workspaceId: string,
  roleKey: string,
): Promise<Permission[]> {
  if (roleIsAllPowerful(roleKey)) {
    return [...PERMISSIONS];
  }

  const [row] = await db
    .select({
      permissions: customRoles.permissions,
      updatedAt: customRoles.updatedAt,
    })
    .from(customRoles)
    .where(
      and(
        eq(customRoles.workspaceId, workspaceId),
        eq(customRoles.key, roleKey),
      ),
    )
    .limit(1);

  if (row) {
    const perms = Array.isArray(row.permissions)
      ? (row.permissions as string[])
      : [];
    return withLegacyRoleDefaults(
      roleKey,
      PERMISSIONS.filter((p) => perms.includes(p)),
      row.updatedAt,
    );
  }

  if (isBuiltinRole(roleKey)) {
    return [...BUILTIN_ROLE_PERMISSIONS[roleKey as BuiltinRole]];
  }

  return [];
}

/**
 * Permissions of a member read from the database alone, never from the request
 * session. Services that run without a session (REST handlers, workers, tests)
 * use this; a missing or inactive member holds nothing.
 */
export async function getMemberPermissions(
  workspaceId: string,
  userId: string,
): Promise<Permission[]> {
  const [row] = await db
    .select({ role: member.role })
    .from(member)
    .where(
      and(
        eq(member.organizationId, workspaceId),
        eq(member.userId, userId),
        eq(member.status, "active"),
      ),
    )
    .limit(1);

  if (!row) {
    return [];
  }

  return getRolePermissions(workspaceId, row.role);
}

