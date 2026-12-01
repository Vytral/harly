import "server-only";

import { and, eq } from "drizzle-orm";

import { customRoles, db, member } from "@harly/db";

import {
  BUILTIN_ROLE_PERMISSIONS,
  LEGACY_ROLE_ALIASES,
  PERMISSIONS,
  builtinRoleDefaultScope,
  builtinRoleScope,
  isBuiltinRole,
  roleIsAllPowerful,
  unrestrictedRoleScope,
  withLegacyRoleDefaults,
  type BuiltinRole,
  type Permission,
  type RoleScope,
} from "@/features/workspaces/permissions";

/** A database handle or an open transaction. */
type Database = typeof db;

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
  database: Database = db,
): Promise<Permission[]> {
  if (roleIsAllPowerful(roleKey)) {
    return [...PERMISSIONS];
  }

  const [row] = await database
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

  // A legacy key with no custom role of its own resolves to its built-in
  // alias, including any override saved for that built-in.
  const alias = LEGACY_ROLE_ALIASES[roleKey];
  if (alias) {
    return getRolePermissions(workspaceId, alias, database);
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


export type RolePolicy = {
  permissions: Permission[];
  scope: RoleScope;
};

/** Resolve capabilities and tenant-local constraints for a role. */
export async function getRolePolicy(
  workspaceId: string,
  roleKey: string,
  database: Database = db,
): Promise<RolePolicy> {
  if (roleIsAllPowerful(roleKey)) {
    return { permissions: [...PERMISSIONS], scope: unrestrictedRoleScope() };
  }

  const [row] = await database
    .select({
      permissions: customRoles.permissions,
      scope: customRoles.scope,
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
    const rawPermissions = Array.isArray(row.permissions)
      ? (row.permissions as string[])
      : [];
    return {
      permissions: withLegacyRoleDefaults(
        roleKey,
        PERMISSIONS.filter((permission) => rawPermissions.includes(permission)),
        row.updatedAt,
      ),
      scope: builtinRoleScope(roleKey, row.scope),
    };
  }

  const alias = LEGACY_ROLE_ALIASES[roleKey];
  if (alias) {
    return getRolePolicy(workspaceId, alias, database);
  }

  return {
    permissions: await getRolePermissions(workspaceId, roleKey, database),
    scope: builtinRoleDefaultScope(roleKey),
  };
}

export type MemberPolicy = RolePolicy & { role: string };

/**
 * The current policy of an active member, read from the database alone.
 * Returns null for a missing, suspended or deactivated member: they hold
 * nothing and may not act. This is the one lookup behind every non-session
 * surface (REST keys, automations) that acts "as" a person.
 */
export async function getMemberPolicy(
  workspaceId: string,
  userId: string,
  database: Database = db,
): Promise<MemberPolicy | null> {
  const [row] = await database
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
  if (!row) return null;
  return { role: row.role, ...(await getRolePolicy(workspaceId, row.role, database)) };
}
