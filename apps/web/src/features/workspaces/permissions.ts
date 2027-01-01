/**
 * Permission catalog , the single source of truth for what actions exist and
 * which roles may perform them. Client-safe (no server imports) so both the
 * enforcement layer and the UI matrix read from the same list.
 *
 * A permission key is `resource:action`. Roles (built-in or custom) own a set
 * of these keys. `owner` is unconditionally all-powerful; `admin` receives the
 * full explicit permission set (see `roleIsAllPowerful`).
 */

export const PERMISSIONS = [
  "jobs:create",
  "jobs:view",
  "jobs:edit",
  "jobs:delete",
  "jobs:publish",
  "jobs:approve",
  "hiring_team:manage",
  "candidates:view",
  "candidates:edit",
  "candidates:reject", // reject / discard a candidate in the pipeline
  "candidates:delete", // trash, restore and purge candidates (GDPR)
  "candidates:export", // CSV exports that carry candidate PII
  "candidates:move",
  "dsar:manage",
  "dsar:export", // the complete export of one candidate, internal records included
  "collab:write", // notes, scorecards, schedule interviews, message
  "interviews:manage",
  "interviews:feedback",
  "tasks:read",
  "tasks:write",
  "offers:manage", // create, edit and send offers
  "offers:approve", // internal approval of an offer before it is sent
  "offers:decide", // record the candidate's answer: accepted, declined, withdrawn
  "templates:manage",
  "reports:read",
  "members:read",
  "members:invite",
  "members:edit",
  "members:remove",
  "invite_links:manage",
  "settings:edit",
  "integrations:manage",
  "roles:manage",
  "security:manage",
  "documents:read",
  "documents:manage",
  "documents:share",
  "automations:manage", // create / edit / toggle / delete workflows
  "mcp:use", // connect an AI client (MCP) and act with your own permissions
  "mcp:manage", // turn MCP on/off, client policy, see and revoke every connection
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/**
 * Tenant-local constraints layered on top of a role's permissions. Keeping
 * this separate from the permission key prevents a role matrix from exploding
 * into combinations such as `jobs:view:engineering:emea`.
 */
export type RoleScope = {
  jobAccess: "all" | "assigned";
  departments: string[];
  regions: string[];
};

export const unrestrictedRoleScope = (): RoleScope => ({
  jobAccess: "all",
  departments: [],
  regions: [],
});

/**
 * The most restrictive scope that exists: assigned jobs only, no department or
 * region. A present scope that cannot be read maps here, so a malformed stored
 * scope never widens access.
 */
const FAIL_CLOSED_ROLE_SCOPE = (): RoleScope => ({
  jobAccess: "assigned",
  departments: [],
  regions: [],
});

/**
 * Parse one allow-list. A missing value is an empty list. Anything else must be
 * an array of strings: non-string entries, or a non-empty list with no usable
 * entry, is malformed and yields undefined. Blanks and duplicates are dropped.
 */
function normalizeScopeList(input: unknown): string[] | undefined {
  if (input === undefined) return [];
  if (!Array.isArray(input)) return undefined;
  if (!input.every((item): item is string => typeof item === "string")) {
    return undefined;
  }
  const cleaned = [
    ...new Set(input.map((item) => item.trim()).filter(Boolean)),
  ];
  return cleaned.length === 0 && input.length > 0 ? undefined : cleaned;
}

/**
 * Read a stored role scope. A missing scope (null, undefined, or an empty
 * object) is unrestricted, which is how built-in roles are stored. A present
 * scope that does not match the write-side schema fails closed to
 * {@link FAIL_CLOSED_ROLE_SCOPE}, so a malformed value cannot grant more access.
 */
export function normalizeRoleScope(raw: unknown): RoleScope {
  if (raw === null || raw === undefined) return unrestrictedRoleScope();
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return FAIL_CLOSED_ROLE_SCOPE();
  }

  const value = raw as Record<string, unknown>;
  if (Object.keys(value).length === 0) return unrestrictedRoleScope();

  const jobAccess =
    value.jobAccess === undefined
      ? "all"
      : value.jobAccess === "all" || value.jobAccess === "assigned"
        ? value.jobAccess
        : undefined;
  const departments = normalizeScopeList(value.departments);
  const regions = normalizeScopeList(value.regions);
  if (jobAccess === undefined || departments === undefined || regions === undefined) {
    return FAIL_CLOSED_ROLE_SCOPE();
  }

  return { jobAccess, departments, regions };
}

/** True when the target role would expose more tenant resources than the actor. */
export function scopeExceedsPrivilege(actor: RoleScope, target: RoleScope) {
  if (actor.jobAccess === "assigned" && target.jobAccess === "all") return true;
  const subset = (held: string[], requested: string[]) =>
    held.length > 0 &&
    (requested.length === 0 ||
      requested.some(
        (value) =>
          !held.some(
            (candidate) =>
              candidate.toLocaleLowerCase() === value.toLocaleLowerCase(),
          ),
      ));
  return (
    subset(actor.departments, target.departments) ||
    subset(actor.regions, target.regions)
  );
}

/** True when the target role has strictly less effective access than the actor. */
export function rolePolicyIsStrictlyBelow(
  actor: { permissions: readonly string[]; scope: RoleScope },
  target: { permissions: readonly string[]; scope: RoleScope },
): boolean {
  if (exceedsPrivilege(actor.permissions, target.permissions)) return false;
  if (scopeExceedsPrivilege(actor.scope, target.scope)) return false;

  const permissionsAreStrictlyNarrower = actor.permissions.some(
    (permission) => !target.permissions.includes(permission),
  );
  const scopeIsStrictlyNarrower = scopeExceedsPrivilege(
    target.scope,
    actor.scope,
  );

  return permissionsAreStrictlyNarrower || scopeIsStrictlyNarrower;
}

export type PermissionGroup = {
  label: string;
  permissions: { key: Permission; label: string; hint?: string }[];
};

/** Grouped for the role-editor matrix. */
export const PERMISSION_GROUPS: PermissionGroup[] = [
  {
    label: "Jobs",
    permissions: [
      { key: "jobs:create", label: "Create jobs" },
      { key: "jobs:view", label: "View jobs" },
      { key: "jobs:edit", label: "Edit jobs" },
      { key: "jobs:delete", label: "Delete jobs", hint: "Move jobs to trash" },
      { key: "jobs:publish", label: "Publish jobs" },
      {
        key: "jobs:approve",
        label: "Approve jobs",
        hint: "Approve jobs before recruiting starts",
      },
      { key: "hiring_team:manage", label: "Manage hiring teams" },
    ],
  },
  {
    label: "Candidates",
    permissions: [
      { key: "candidates:edit", label: "Edit candidates" },
      { key: "candidates:view", label: "View candidates" },
      {
        key: "candidates:reject",
        label: "Reject candidates",
        hint: "Reject or discard a candidate in the pipeline, single or in bulk",
      },
      {
        key: "candidates:delete",
        label: "Delete candidates",
        hint: "Move candidates to trash, restore them and purge their data",
      },
      {
        key: "candidates:export",
        label: "Export candidate data",
        hint: "Download CSV exports that contain candidate personal data",
      },
      { key: "candidates:move", label: "Move in pipeline" },
    ],
  },
  {
    label: "Privacy",
    permissions: [
      {
        key: "dsar:manage",
        label: "Review privacy requests",
        hint: "Approve or deny candidate data export and erasure requests",
      },
      {
        key: "dsar:export",
        label: "Export a candidate's complete data",
        hint: "Download everything held about one candidate for a formal access request, including notes, tags, evaluations and internal mail",
      },
    ],
  },
  {
    label: "Collaboration",
    permissions: [
      {
        key: "collab:write",
        label: "Notes, evaluations & scheduling",
        hint: "Write notes, add scorecards, schedule interviews, email candidates",
      },
      { key: "interviews:manage", label: "Manage interviews" },
      { key: "interviews:feedback", label: "Submit interview feedback" },
      {
        key: "tasks:read",
        label: "View tasks",
      },
      {
        key: "tasks:write",
        label: "Create and manage tasks",
        hint: "Create, edit, assign, complete, and archive tasks",
      },
      {
        key: "offers:manage",
        label: "Manage offers",
        hint: "Create, send and decide job offers",
      },
      {
        key: "offers:approve",
        label: "Approve offers",
        hint: "Internal approval of an offer before it is sent",
      },
      {
        key: "offers:decide",
        label: "Record offer responses",
        hint: "Mark an offer accepted, declined or withdrawn",
      },
      {
        key: "templates:manage",
        label: "Manage email templates",
      },
    ],
  },
  {
    label: "Documents",
    permissions: [
      { key: "documents:read", label: "View documents" },
      { key: "documents:manage", label: "Upload and manage documents" },
      {
        key: "documents:share",
        label: "Share documents",
        hint: "Change document access and member restrictions",
      },
    ],
  },
  {
    label: "Analytics",
    permissions: [
      {
        key: "reports:read",
        label: "View reports",
        hint: "View recruiting metrics, funnels, sources, and hiring trends",
      },
    ],
  },
  {
    label: "Automations",
    permissions: [
      {
        key: "automations:manage",
        label: "Manage automations",
        hint: "Create, edit, toggle, and delete recruiting workflows",
      },
    ],
  },
  {
    label: "AI agents (MCP)",
    permissions: [
      {
        key: "mcp:use",
        label: "Connect AI agents",
        hint: "Connect Claude, ChatGPT, Cursor and other MCP clients to Harly. They act with your own permissions, never more",
      },
      {
        key: "mcp:manage",
        label: "Manage AI agent access",
        hint: "Turn MCP on or off for the workspace, choose which clients may connect, and revoke anyone's connection",
      },
    ],
  },
  {
    label: "Administration",
    permissions: [
      { key: "members:read", label: "View members & invitations" },
      {
        key: "members:invite",
        label: "Invite members",
        hint: "Send invites, cancel invites, and add existing users",
      },
      { key: "members:edit", label: "Change member roles" },
      { key: "members:remove", label: "Remove members" },
      { key: "invite_links:manage", label: "Manage invite links" },
      { key: "settings:edit", label: "Edit workspace settings" },
      { key: "integrations:manage", label: "Manage integrations" },
      { key: "roles:manage", label: "Manage roles & permissions" },
      {
        key: "security:manage",
        label: "Manage workspace security",
        hint: "2FA enforcement, SSO, and security settings",
      },
    ],
  },
];

export const PERMISSION_LABELS: Record<Permission, string> = Object.fromEntries(
  PERMISSION_GROUPS.flatMap((g) => g.permissions.map((p) => [p.key, p.label])),
) as Record<Permission, string>;

/** Built-in role keys (cannot be deleted; only `owner` is unconditionally all-powerful , `admin` gets the full explicit permission set). */
export const BUILTIN_ROLES = [
  "owner",
  "admin",
  "recruiter",
  "hiring_manager",
  "coordinator",
  "sourcer",
  "interviewer",
  "viewer",
] as const;
export type BuiltinRole = (typeof BUILTIN_ROLES)[number];

/** Default permission sets for built-in roles. */
export const BUILTIN_ROLE_PERMISSIONS: Record<BuiltinRole, Permission[]> = {
  owner: [...PERMISSIONS],
  admin: [...PERMISSIONS],
  recruiter: [
    "jobs:create",
    "jobs:view",
    "jobs:edit",
    "jobs:publish",
    "hiring_team:manage",
    "candidates:view",
    "candidates:edit",
    "candidates:reject",
    "candidates:export",
    "candidates:move",
    "collab:write",
    "interviews:manage",
    "interviews:feedback",
    "tasks:read",
    "tasks:write",
    "offers:manage",
    "offers:decide",
    "templates:manage",
    "reports:read",
    "members:read",
    "dsar:manage",
    "documents:read",
    "documents:manage",
    "documents:share",
    "automations:manage",
    "mcp:use",
  ],
  hiring_manager: [
    "jobs:view",
    "jobs:edit",
    "jobs:approve",
    "candidates:view",
    "candidates:move",
    "collab:write",
    "interviews:feedback",
    "tasks:read",
    "tasks:write",
    "members:read",
    "reports:read",
    "documents:read",
    "mcp:use",
  ],
  // Schedules and runs interviews, keeps tasks moving and advances candidates.
  // No offers, no rejecting, no deleting, no exports.
  coordinator: [
    "jobs:view",
    "candidates:view",
    "candidates:move",
    "collab:write",
    "interviews:manage",
    "interviews:feedback",
    "tasks:read",
    "tasks:write",
    "documents:read",
    "members:read",
  ],
  // Finds and maintains candidates and the talent pool. Cannot move stages,
  // reject, make offers or export.
  sourcer: [
    "jobs:view",
    "candidates:view",
    "candidates:edit",
    "collab:write",
    "tasks:read",
    "tasks:write",
    "documents:read",
    "members:read",
  ],
  // Interviews the candidates of the jobs they are assigned to and leaves
  // feedback. collab:write is what scorecards and notes check today.
  interviewer: [
    "jobs:view",
    "candidates:view",
    "collab:write",
    "interviews:feedback",
    "tasks:read",
    "documents:read",
  ],
  // Read-only: jobs, candidates, tasks, documents and reports. No writes.
  viewer: [
    "jobs:view",
    "candidates:view",
    "tasks:read",
    "documents:read",
    "reports:read",
  ],
};

/** One-line description of each built-in role, shown in Members & roles. */
export const BUILTIN_ROLE_DESCRIPTIONS: Record<BuiltinRole, string> = {
  owner: "Full control of the workspace. The only role that can grant Owner.",
  admin: "Full access except granting Owner; manages members, roles and settings.",
  recruiter: "Runs hiring end to end: jobs, candidates, interviews and offers.",
  hiring_manager:
    "Reviews and advances candidates, approves jobs and leaves feedback.",
  coordinator:
    "Schedules interviews, manages tasks and moves candidates. No offers or deletion.",
  sourcer:
    "Adds and edits candidates and the talent pool. Cannot move stages or make offers.",
  interviewer:
    "Sees candidates on assigned jobs only and submits interview feedback.",
  viewer: "Read-only access to jobs, candidates and reports.",
};

/**
 * Default job scope of each built-in role. Only roles listed here differ from
 * unrestricted; an explicit scope saved on the role overrides it.
 */
export const BUILTIN_ROLE_SCOPES: Partial<Record<BuiltinRole, RoleScope>> = {
  interviewer: { jobAccess: "assigned", departments: [], regions: [] },
};

export function builtinRoleDefaultScope(role: string): RoleScope {
  const scope = isBuiltinRole(role) ? BUILTIN_ROLE_SCOPES[role] : undefined;
  return scope ? { ...scope } : unrestrictedRoleScope();
}

/**
 * A stored scope of `{}` (the column default) means "not chosen": built-in roles
 * with a narrower default keep it. Any explicit scope wins.
 */
export function builtinRoleScope(role: string, stored: unknown): RoleScope {
  const empty =
    stored === null ||
    stored === undefined ||
    (typeof stored === "object" &&
      !Array.isArray(stored) &&
      Object.keys(stored as object).length === 0);
  return empty ? builtinRoleDefaultScope(role) : normalizeRoleScope(stored);
}

/**
 * `custom_roles` rows override a built-in role's defaults wholesale, so a row
 * saved before MCP existed does not list `mcp:use` even though the built-in
 * recruiter / hiring manager now has it. Rows last written before this instant
 * predate the permission: their admin could not have chosen to withhold it, so
 * they inherit the new built-in default. Any later save carries an explicit
 * choice and is taken as is. No data migration needed.
 */
export const MCP_PERMISSIONS_INTRODUCED_AT = new Date("2026-10-31T00:00:00Z");

const LEGACY_MCP_DEFAULT_ROLES: ReadonlySet<string> = new Set([
  "recruiter",
  "hiring_manager",
]);

/**
 * Scorecards used to require `collab:write`; they now require
 * `interviews:feedback`. A role override last written before this instant could
 * not have chosen to withhold it, so anyone it lets write feedback keeps doing
 * so. Any later save carries an explicit choice and is taken as is.
 */
export const FEEDBACK_PERMISSION_ENFORCED_AT = new Date("2026-12-01T00:00:00Z");

/** Apply new built-in defaults to a stored override that predates them. */
export function withLegacyRoleDefaults(
  roleKey: string,
  permissions: Permission[],
  updatedAt: Date | string | null | undefined,
): Permission[] {
  const writtenAt = updatedAt ? new Date(updatedAt).getTime() : Number.NaN;
  const legacy =
    Number.isFinite(writtenAt) &&
    writtenAt < MCP_PERMISSIONS_INTRODUCED_AT.getTime();
  let next = permissions;
  if (
    legacy &&
    LEGACY_MCP_DEFAULT_ROLES.has(roleKey) &&
    !next.includes("mcp:use")
  ) {
    next = [...next, "mcp:use"];
  }
  if (
    Number.isFinite(writtenAt) &&
    writtenAt < FEEDBACK_PERMISSION_ENFORCED_AT.getTime() &&
    next.includes("collab:write") &&
    !next.includes("interviews:feedback")
  ) {
    next = [...next, "interviews:feedback"];
  }
  return next;
}

export function isBuiltinRole(role: string): role is BuiltinRole {
  return (BUILTIN_ROLES as readonly string[]).includes(role);
}

/**
 * Role keys stored before built-in roles existed, and the built-in role each
 * one means today. `member` is Better Auth's default membership role; Harly
 * has always treated it as a recruiter (`normalizeWorkspaceRole`), so members
 * still holding it resolve to Recruiter's permissions, scope, label and count.
 * A custom role saved under the same key wins over the alias.
 */
export const LEGACY_ROLE_ALIASES: Readonly<Record<string, BuiltinRole>> = {
  member: "recruiter",
};

/**
 * The role a stored key stands for. Keys that name a built-in or one of the
 * workspace's custom roles (`customRoleKeys`) are returned as is; a legacy
 * key with no custom role of its own resolves to its built-in alias; any
 * other key is returned unchanged (and grants nothing).
 */
export function effectiveRoleKey(
  stored: string,
  customRoleKeys: Iterable<string> = [],
): string {
  if (isBuiltinRole(stored)) return stored;
  for (const key of customRoleKeys) {
    if (key === stored) return stored;
  }
  return LEGACY_ROLE_ALIASES[stored] ?? stored;
}

/**
 * Only the owner is unconditionally all-powerful and non-editable , the single
 * keyholder who can never be locked out. Every other role (admin included) runs
 * on its explicit permission set, so it can be tuned.
 */
export function roleIsAllPowerful(role: string): boolean {
  return role === "owner";
}

export function hasPermission(
  permissions: readonly string[],
  key: Permission,
): boolean {
  return permissions.includes(key);
}

/**
 * Privilege-ceiling check: true when `granted` contains any permission the
 * `actor` doesn't already hold , i.e. granting it would be an escalation.
 * The single source of truth used by every server guard that assigns a role
 * or edits a role's permission set. Client-safe and pure so it's unit-testable.
 */
export function exceedsPrivilege(
  actor: readonly string[],
  granted: readonly string[],
): boolean {
  const held = new Set(actor);
  return granted.some((p) => !held.has(p));
}

export function roleLabel(role: string): string {
  return role.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Which permission gates each settings section. Single source of truth shared
 * by the nav (to hide what you can't open) and each page (to redirect direct
 * URL access). Sections not listed here are open to any member.
 */
export const SETTINGS_SECTION_PERMISSION: Record<
  string,
  Permission | Permission[]
> = {
  "/settings": "settings:edit",
  "/settings/members": "members:read",
  // Interview types are for whoever manages interviews; the rest of the page
  // needs `settings:edit` and is hidden without it.
  "/settings/hiring": ["settings:edit", "interviews:manage"],
  "/settings/roles": "roles:manage",
  "/settings/ai": "settings:edit",
  "/settings/email": "settings:edit",
  "/settings/email/log": "settings:edit",
  "/settings/notifications": "settings:edit",
  // Listed in the settings menu, though they open outside it.
  "/dashboard/career-page": "settings:edit",
  "/dashboard/templates": "templates:manage",
  "/settings/integrations": "integrations:manage",
  "/settings/developers": "integrations:manage",
  "/settings/ai-agents": ["mcp:use", "mcp:manage"],
  "/settings/security": "security:manage",
  "/settings/legal": ["settings:edit", "dsar:manage"],
  "/settings/portal": "settings:edit",
  "/settings/signature": "settings:edit",
};
