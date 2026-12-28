import "server-only";

import type { Route } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";

import { isDemoMode } from "@harly/config";
import { isLiveSandboxWorkspace } from "@/features/demo/sandbox-state";

import { auth } from "@/lib/auth";
import { db } from "@harly/db";
import {
  member as authMembers,
  organization as authOrganizations,
  user as authUsers,
} from "@harly/db";
import { getMcpActor, type McpActor } from "@/lib/mcp/actor";
import {
  evaluateSessionPolicy,
  SETUP_WAIVER_HEADER,
  type PolicyBlock,
  type PolicyBlockCode,
} from "@/server/security/session-policy";
import {
  normalizeWorkspaceRole,
  type WorkspaceRole,
  type WorkspaceRoleKey,
} from "@/features/workspaces/roles";
import { getTranslations } from "@/i18n/server";

type Session = NonNullable<Awaited<ReturnType<typeof auth.api.getSession>>>;

export type WorkspaceOrganization = {
  id: string;
  name: string;
  slug: string;
  logo: string | null;
};

export type WorkspaceContext = {
  session: Session["session"];
  user: Session["user"];
  organization: WorkspaceOrganization;
  membership: {
    id: string;
    role: WorkspaceRole;
  };
  /** Normalized built-in role (custom keys collapse to "recruiter"). Legacy. */
  role: WorkspaceRole;
  /** Raw membership role key , may be a custom-role slug. Drives permissions. */
  roleKey: WorkspaceRoleKey;
};

type ResolveWorkspaceContextOptions = {
  fallbackToFirstOrganization?: boolean;
  /**
   * `false` only to decide where to send someone (is there a membership at
   * all?). The result must never be used to read or write workspace data.
   */
  enforcePolicy?: boolean;
};

/** A server action refused by the workspace security policy. */
export class WorkspaceAccessError extends Error {
  readonly code: PolicyBlockCode;

  constructor(blocked: PolicyBlock) {
    super(blocked.message);
    this.name = "WorkspaceAccessError";
    this.code = blocked.code;
  }
}

// A page asks for its workspace many times; judge the session once per request.
const verdicts = new WeakMap<object, Map<string, Promise<PolicyBlock | null>>>();

async function workspacePolicyBlock(
  session: Session,
  organizationId: string,
): Promise<PolicyBlock | null> {
  const requestHeaders = await headers();
  // Set by proxy.ts on reads of the security pages only.
  const waiveSetup =
    requestHeaders.get(SETUP_WAIVER_HEADER) === "1" && !requestHeaders.has("next-action");

  let seen = verdicts.get(requestHeaders);
  if (!seen) verdicts.set(requestHeaders, (seen = new Map()));
  const key = `${session.session.id}:${organizationId}`;
  let verdict = seen.get(key);
  if (!verdict) {
    verdict = evaluateSessionPolicy({
      userId: session.user.id,
      email: session.user.email,
      sessionId: session.session.id,
      activeOrganizationId: organizationId,
      headers: requestHeaders,
      waiveSetup,
    });
    seen.set(key, verdict);
  }
  return verdict;
}

type ResolvedMembership = {
  organization: WorkspaceOrganization;
  membership: { id: string; role: string };
};

const organizationColumns = {
  organizationId: authOrganizations.id,
  name: authOrganizations.name,
  slug: authOrganizations.slug,
  logo: authOrganizations.logo,
  memberId: authMembers.id,
  role: authMembers.role,
};

function toResolvedMembership(row: {
  organizationId: string;
  name: string;
  slug: string;
  logo: string | null;
  memberId: string;
  role: string;
}): ResolvedMembership {
  return {
    organization: {
      id: row.organizationId,
      name: row.name,
      slug: row.slug,
      logo: row.logo,
    },
    membership: { id: row.memberId, role: row.role },
  };
}

async function getMembershipForOrganization(
  userId: string,
  organizationId: string,
): Promise<ResolvedMembership | null> {
  const [row] = await db
    .select(organizationColumns)
    .from(authMembers)
    .innerJoin(
      authOrganizations,
      eq(authOrganizations.id, authMembers.organizationId),
    )
    .where(
      and(
        eq(authMembers.userId, userId),
        eq(authMembers.organizationId, organizationId),
        eq(authMembers.status, "active"),
      ),
    )
    .limit(1);

  return row ? toResolvedMembership(row) : null;
}

async function getFirstMembership(
  userId: string,
): Promise<ResolvedMembership | null> {
  const [row] = await db
    .select(organizationColumns)
    .from(authMembers)
    .innerJoin(
      authOrganizations,
      eq(authOrganizations.id, authMembers.organizationId),
    )
    .where(and(eq(authMembers.userId, userId), eq(authMembers.status, "active")))
    .orderBy(authOrganizations.name)
    .limit(1);

  return row ? toResolvedMembership(row) : null;
}

/**
 * Context for a verified MCP actor (see lib/mcp/actor.ts). The user must still
 * be an active member of the workspace the token was issued for; a removed or
 * suspended member resolves to null exactly like a signed-out browser. The
 * session object is synthetic: it never matches a row in the session table, so
 * session-management actions cannot be driven through MCP.
 */
async function resolveMcpWorkspaceContext(actor: McpActor): Promise<WorkspaceContext | null> {
  const [resolved, [userRow]] = await Promise.all([
    getMembershipForOrganization(actor.userId, actor.workspaceId),
    db.select().from(authUsers).where(eq(authUsers.id, actor.userId)).limit(1),
  ]);
  if (!resolved || !userRow) return null;
  if (isDemoMode() && !(await isLiveSandboxWorkspace(resolved.organization.id))) {
    return null;
  }
  const now = new Date();
  const role = normalizeWorkspaceRole(resolved.membership.role);
  const session = {
    id: `mcp:${actor.grantId}:${actor.requestId}`,
    token: `mcp:${actor.requestId}`,
    userId: actor.userId,
    activeOrganizationId: actor.workspaceId,
    expiresAt: new Date(now.getTime() + 5 * 60_000),
    createdAt: now,
    updatedAt: now,
    ipAddress: null,
    userAgent: `mcp:${actor.clientName}`,
  } as unknown as Session["session"];
  return {
    session,
    user: userRow as unknown as Session["user"],
    organization: resolved.organization,
    membership: { id: resolved.membership.id, role },
    role,
    roleKey: resolved.membership.role,
  };
}

type WorkspaceAccess = { context: WorkspaceContext; blocked: PolicyBlock | null };

/** The staff session's workspace and what, if anything, keeps the session out. */
async function resolveSessionAccess(
  options: ResolveWorkspaceContextOptions = {},
): Promise<WorkspaceAccess | null> {
  const { fallbackToFirstOrganization = true } = options;
  const session = await auth.api.getSession({ headers: await headers() });

  if (!session) {
    return null;
  }

  const resolved =
    (session.session.activeOrganizationId
      ? await getMembershipForOrganization(
          session.user.id,
          session.session.activeOrganizationId,
        )
      : null) ??
    (fallbackToFirstOrganization
      ? await getFirstMembership(session.user.id)
      : null);

  if (!resolved) {
    return null;
  }

  // Public demo: a session only counts while it points at a live per-visitor
  // sandbox. This is the one resolver every page, action and API route goes
  // through, so an expired sandbox or an old shared-account cookie stops
  // working everywhere at once, not just behind a layout redirect.
  if (isDemoMode() && !(await isLiveSandboxWorkspace(resolved.organization.id))) {
    return null;
  }

  const role = normalizeWorkspaceRole(resolved.membership.role);

  const context: WorkspaceContext = {
    session: session.session,
    user: session.user,
    organization: resolved.organization,
    membership: { id: resolved.membership.id, role },
    role,
    roleKey: resolved.membership.role,
  };
  const blocked =
    options.enforcePolicy === false
      ? null
      : await workspacePolicyBlock(session, resolved.organization.id);
  return { context, blocked };
}

/** Null too when the security policy keeps the session out. */
export async function getWorkspaceContextOrNull(
  options?: ResolveWorkspaceContextOptions,
): Promise<WorkspaceContext | null> {
  const mcpActor = getMcpActor();
  if (mcpActor) return resolveMcpWorkspaceContext(mcpActor);

  const access = await resolveSessionAccess(options);
  return access && !access.blocked ? access.context : null;
}

export async function getWorkspaceContext() {
  const mcpActor = getMcpActor();
  if (mcpActor) {
    const context = await resolveMcpWorkspaceContext(mcpActor);
    // No redirects for API callers: the MCP route maps this to an auth error.
    if (!context) throw new Error("MCP actor is no longer a member of this workspace.");
    return context;
  }

  const session = await auth.api.getSession({ headers: await headers() });

  if (!session) {
    redirect("/login");
  }

  const access = await resolveSessionAccess();

  if (!access) {
    redirect((isDemoMode() ? "/enter" : "/onboarding") as Route);
  }

  if (access.blocked) {
    if ((await headers()).has("next-action")) throw new WorkspaceAccessError(access.blocked);
    // Without a page of its own, the proxy answers /dashboard with the reason.
    redirect((access.blocked.gate ?? "/dashboard") as Route);
  }

  return access.context;
}

export async function requireWorkspaceRole(allowedRoles: WorkspaceRole[]) {
  const context = await getWorkspaceContext();

  if (!allowedRoles.includes(context.role)) {
    const t = await getTranslations("server.workspaces.permissions");
    throw new Error(t("noPermission"));
  }

  return context;
}
