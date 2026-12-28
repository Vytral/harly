import "server-only";

import crypto from "node:crypto";
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import {
  customRoles,
  db,
  member,
  memberStatusEnum,
  scimTokens,
  session,
  user,
  eraseMemberCalendarData,
} from "@harly/db";
import { logAuditEvent } from "@/lib/audit-log";

export const SCIM_USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
export const SCIM_LIST_SCHEMA =
  "urn:ietf:params:scim:api:messages:2.0:ListResponse";

type MemberStatus = (typeof memberStatusEnum.enumValues)[number];

export type ScimTokenRecord = typeof scimTokens.$inferSelect;
export type ScimUserInput = {
  externalId?: string;
  userName?: string;
  active?: boolean;
  displayName?: string;
  name?: { givenName?: string; familyName?: string; formatted?: string };
  emails?: Array<{ value?: string; primary?: boolean; type?: string }>;
  title?: string;
  department?: string;
  region?: string;
  team?: string;
  manager?: { value?: string };
  roles?: Array<{ value?: string }>;
};

export type ScimUser = {
  schemas: string[];
  id: string;
  externalId?: string;
  userName: string;
  displayName: string;
  active: boolean;
  name: { formatted: string; givenName?: string; familyName?: string };
  emails: Array<{ value: string; primary: boolean; type: string }>;
  title?: string;
  department?: string;
  region?: string;
  team?: string;
  manager?: { value: string };
  meta: { resourceType: "User"; created: string; lastModified: string; location: string };
};

/** An error the SCIM routes translate into an RFC 7644 error response. */
export class ScimError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly scimType?: string,
  ) {
    super(message);
    this.name = "ScimError";
  }
}

export type ScimFilter =
  | { attribute: "userName"; value: string }
  | { attribute: "externalId"; value: string };

/**
 * Parse the filters Harly supports: `userName eq "x"` and `externalId eq "x"`.
 * Anything else is rejected with `invalidFilter` rather than silently ignored,
 * so an IdP never mistakes "unsupported" for "matches everything".
 */
export function parseScimFilter(filter: string | undefined): ScimFilter | null {
  const trimmed = filter?.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^(userName|externalId)\s+eq\s+"((?:[^"\\]|\\.)*)"$/i);
  if (!match) {
    throw new ScimError(
      'Unsupported filter. Only `userName eq "value"` and `externalId eq "value"` are supported.',
      400,
      "invalidFilter",
    );
  }
  const value = match[2]!.replace(/\\(.)/g, "$1");
  return match[1]!.toLowerCase() === "username"
    ? { attribute: "userName", value }
    : { attribute: "externalId", value };
}

/** SCIM clients send booleans as JSON booleans or as "True"/"False" strings. */
export function parseScimBoolean(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
  }
  throw new ScimError("`active` must be a boolean.", 400, "invalidValue");
}

export function hashScimToken(token: string) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function createScimTokenValue() {
  const raw = `harly_scim_${crypto.randomBytes(32).toString("base64url")}`;
  return { raw, prefix: raw.slice(0, 18), hash: hashScimToken(raw) };
}

export async function resolveScimToken(
  authorization: string | null,
  workspaceId: string,
): Promise<ScimTokenRecord | null> {
  if (!authorization?.startsWith("Bearer ")) return null;
  const raw = authorization.slice(7).trim();
  if (!raw || raw.length > 200) return null;

  const [token] = await db
    .select()
    .from(scimTokens)
    .where(
      and(
        eq(scimTokens.workspaceId, workspaceId),
        eq(scimTokens.tokenHash, hashScimToken(raw)),
      ),
    )
    .limit(1);

  if (!token || token.revokedAt || (token.expiresAt && token.expiresAt <= new Date())) {
    return null;
  }

  await db
    .update(scimTokens)
    .set({ lastUsedAt: new Date() })
    .where(eq(scimTokens.id, token.id));
  return token;
}

function clean(value: string | undefined, max = 200) {
  const result = value?.trim();
  return result ? result.slice(0, max) : undefined;
}

function emailFromInput(input: ScimUserInput) {
  return clean(
    input.emails?.find((email) => email.primary)?.value ??
      input.emails?.[0]?.value ??
      input.userName,
    320,
  )?.toLowerCase();
}

function displayNameFromInput(input: ScimUserInput, fallback: string) {
  return (
    clean(input.displayName) ??
    clean(input.name?.formatted) ??
    ([clean(input.name?.givenName), clean(input.name?.familyName)]
      .filter(Boolean)
      .join(" ") || fallback)
  );
}

const SCIM_BUILTIN_ROLES: readonly string[] = [
  "admin",
  "recruiter",
  "hiring_manager",
  "coordinator",
  "sourcer",
  "interviewer",
  "viewer",
];

/**
 * The workspace role a SCIM user is provisioned with: a built-in role or a
 * custom role of this workspace, by key. A role the workspace does not have is
 * refused with a SCIM error instead of silently becoming a recruiter, so an IdP
 * misconfiguration is visible and never grants access nobody chose. A user
 * provisioned without any role is a recruiter. Ownership is never assigned
 * through SCIM.
 */
async function roleFromInput(workspaceId: string, input: ScimUserInput): Promise<string> {
  const role = input.roles?.find((item) => item.value?.trim())?.value?.trim().toLowerCase();
  if (!role) return "recruiter";
  if (role === "owner") {
    throw new ScimError(
      "The owner role cannot be assigned through SCIM.",
      400,
      "invalidValue",
    );
  }
  if (SCIM_BUILTIN_ROLES.includes(role)) return role;
  const [custom] = await db
    .select({ key: customRoles.key })
    .from(customRoles)
    .where(
      and(
        eq(customRoles.workspaceId, workspaceId),
        sql`lower(${customRoles.key}) = ${role}`,
      ),
    )
    .limit(1);
  if (!custom) {
    throw new ScimError(
      `Unknown role "${role.slice(0, 80)}". Use a built-in role or the key of a custom role of this workspace.`,
      400,
      "invalidValue",
    );
  }
  return custom.key;
}

/**
 * Fields a SCIM PATCH without a `path` may set. Everything else (id, schemas,
 * meta, externalId, unknown keys such as `__proto__`) is dropped instead of
 * being copied onto the update input.
 */
const SCIM_PATCHABLE_USER_KEYS = [
  "userName",
  "displayName",
  "name",
  "emails",
  "title",
  "department",
  "region",
  "team",
  "manager",
  "roles",
] as const;

export function pickScimPatchFields(value: unknown): Partial<ScimUserInput> {
  const picked: Record<string, unknown> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return picked;
  for (const key of SCIM_PATCHABLE_USER_KEYS) {
    if (Object.hasOwn(value, key)) picked[key] = (value as Record<string, unknown>)[key];
  }
  return picked as Partial<ScimUserInput>;
}

/**
 * Workspace owners are managed in Harly, never through the IdP: SCIM may not
 * deactivate, demote or re-address an owner (this also protects the last
 * owner from being locked out of their own workspace).
 */
function isOwnerRole(role: string | null): boolean {
  return (role ?? "").split(",").some((part) => part.trim() === "owner");
}

export function assertScimMayModifyMember(
  existing: { role: string | null; email: string },
  input: Pick<ScimUserInput, "active" | "roles">,
  nextEmail: string,
): void {
  if (!isOwnerRole(existing.role)) return;
  // Re-sending "owner" is harmless (and the role is never changed for owners);
  // any other requested role would be a demotion.
  const demotes = Boolean(
    input.roles?.some((item) => item.value && item.value.trim().toLowerCase() !== "owner"),
  );
  if (input.active === false || demotes || nextEmail !== existing.email.toLowerCase()) {
    throw new ScimError(
      "Workspace owners cannot be deactivated, demoted or re-addressed through SCIM. Manage them in Harly.",
      403,
      "mutability",
    );
  }
}

function statusFromActive(active: boolean | undefined): MemberStatus {
  return active === false ? "inactive" : "active";
}

function toScimUser(row: {
  memberId: string;
  userId: string;
  externalId: string | null;
  memberStatus: MemberStatus;
  department: string | null;
  region: string | null;
  team: string | null;
  managerMemberId: string | null;
  memberCreatedAt: Date;
  memberUpdatedAt: Date;
  name: string;
  email: string;
  jobTitle: string | null;
}, baseUrl: string): ScimUser {
  const nameParts = row.name.trim().split(/\s+/);
  return {
    schemas: [SCIM_USER_SCHEMA],
    id: row.memberId,
    ...(row.externalId ? { externalId: row.externalId } : {}),
    userName: row.email,
    displayName: row.name,
    active: row.memberStatus === "active",
    name: {
      formatted: row.name,
      ...(nameParts[0] ? { givenName: nameParts[0] } : {}),
      ...(nameParts.length > 1 ? { familyName: nameParts.slice(1).join(" ") } : {}),
    },
    emails: [{ value: row.email, primary: true, type: "work" }],
    ...(row.jobTitle ? { title: row.jobTitle } : {}),
    ...(row.department ? { department: row.department } : {}),
    ...(row.region ? { region: row.region } : {}),
    ...(row.team ? { team: row.team } : {}),
    ...(row.managerMemberId ? { manager: { value: row.managerMemberId } } : {}),
    meta: {
      resourceType: "User",
      created: row.memberCreatedAt.toISOString(),
      lastModified: row.memberUpdatedAt.toISOString(),
      location: `${baseUrl}/Users/${row.memberId}`,
    },
  };
}

async function findMember(workspaceId: string, id: string) {
  const [row] = await db
    .select({
      memberId: member.id,
      userId: user.id,
      role: member.role,
      externalId: member.scimExternalId,
      memberStatus: member.status,
      department: member.department,
      region: member.region,
      team: member.team,
      managerMemberId: member.managerMemberId,
      memberCreatedAt: member.createdAt,
      memberUpdatedAt: member.updatedAt,
      name: user.name,
      email: user.email,
      jobTitle: user.jobTitle,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, workspaceId), eq(member.id, id)))
    .limit(1);
  return row;
}

export async function getScimUser(workspaceId: string, id: string, baseUrl: string) {
  const row = await findMember(workspaceId, id);
  return row ? toScimUser(row, baseUrl) : null;
}

export async function listScimUsers(
  workspaceId: string,
  baseUrl: string,
  startIndex: number,
  count: number,
  filter?: string,
) {
  const safeStart = Math.max(1, startIndex);
  const safeCount = Math.min(100, Math.max(1, count));
  const parsed = parseScimFilter(filter);
  const where = and(
    eq(member.organizationId, workspaceId),
    parsed?.attribute === "userName"
      ? sql`lower(${user.email}) = ${parsed.value.toLowerCase()}`
      : undefined,
    parsed?.attribute === "externalId"
      ? eq(member.scimExternalId, parsed.value)
      : undefined,
  );
  const rows = await db
    .select({
      memberId: member.id,
      userId: user.id,
      externalId: member.scimExternalId,
      memberStatus: member.status,
      department: member.department,
      region: member.region,
      team: member.team,
      managerMemberId: member.managerMemberId,
      memberCreatedAt: member.createdAt,
      memberUpdatedAt: member.updatedAt,
      name: user.name,
      email: user.email,
      jobTitle: user.jobTitle,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(where)
    .orderBy(asc(user.email), asc(member.id))
    .limit(safeCount)
    .offset(safeStart - 1);
  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(where);
  return {
    schemas: [SCIM_LIST_SCHEMA],
    totalResults: Number(total),
    startIndex: safeStart,
    itemsPerPage: rows.length,
    Resources: rows.map((row) => toScimUser(row, baseUrl)),
  };
}

export async function upsertScimUser(
  workspaceId: string,
  input: ScimUserInput,
  baseUrl: string,
  options: {
    /** `create` (POST) refuses to touch an existing member with a 409. */
    mode?: "create" | "update";
    /** Update exactly this member (PUT/PATCH) instead of matching by identity. */
    memberId?: string;
  } = {},
) {
  const email = emailFromInput(input);
  if (!email || !email.includes("@")) {
    throw new ScimError("SCIM userName/email is required.", 400, "invalidValue");
  }
  const externalId = clean(input.externalId, 255);
  const lookupMember = async (match: SQL) => {
    const [row] = await db
      .select({
        memberId: member.id,
        userId: member.userId,
        role: member.role,
        externalId: member.scimExternalId,
        memberStatus: member.status,
        department: member.department,
        region: member.region,
        team: member.team,
        managerMemberId: member.managerMemberId,
        memberCreatedAt: member.createdAt,
        memberUpdatedAt: member.updatedAt,
        name: user.name,
        email: user.email,
        jobTitle: user.jobTitle,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, workspaceId), match))
      .orderBy(asc(member.createdAt), asc(member.id))
      .limit(1);
    return row;
  };
  // Match by ONE identifier. A PUT/PATCH targets the member in the URL. Otherwise
  // the externalId (the IdP's stable id) wins; only when it matches nobody do we
  // fall back to the email. Matching "externalId OR email" would let a payload
  // pair one person's externalId with another person's email and rewrite the
  // wrong account.
  let existing: Awaited<ReturnType<typeof lookupMember>> | undefined;
  if (options.memberId) {
    existing = await lookupMember(eq(member.id, options.memberId));
  } else {
    if (externalId) {
      existing = await lookupMember(eq(member.scimExternalId, externalId));
    }
    if (!existing) {
      existing = await lookupMember(sql`lower(${user.email}) = ${email}`);
      if (existing && externalId && existing.externalId && existing.externalId !== externalId) {
        throw new ScimError(
          "That userName already belongs to a user with a different externalId.",
          409,
          "uniqueness",
        );
      }
    }
  }
  if (options.memberId && !existing) {
    throw new ScimError("User not found.", 404);
  }
  if (existing && options.mode === "create") {
    throw new ScimError(
      "A user with this userName or externalId already exists.",
      409,
      "uniqueness",
    );
  }
  if (existing) {
    assertScimMayModifyMember(existing, input, email);
    if (email !== existing.email.toLowerCase()) {
      const [clash] = await db
        .select({ id: user.id })
        .from(user)
        .where(sql`lower(${user.email}) = ${email}`)
        .limit(1);
      if (clash && clash.id !== existing.userId) {
        throw new ScimError("userName is already in use.", 409, "uniqueness");
      }
    }
  }
  if (!existing) {
    // The email belongs to an account outside this workspace: never attach it.
    const [taken] = await db
      .select({ id: user.id })
      .from(user)
      .where(sql`lower(${user.email}) = ${email}`)
      .limit(1);
    if (taken) {
      throw new ScimError("userName is already in use.", 409, "uniqueness");
    }
  }
  // Resolve the role before anything is written, so a bad role fails the whole request.
  const role = input.roles || !existing ? await roleFromInput(workspaceId, input) : null;
  const name = displayNameFromInput(input, email.split("@")[0] ?? email);
  const active = statusFromActive(input.active);
  const managerId = clean(input.manager?.value);
  const manager = managerId
    ? await findMember(workspaceId, managerId)
    : null;

  const memberId = await db.transaction(async (tx) => {
    if (existing) {
      await tx.update(user).set({
        name,
        email,
        jobTitle: clean(input.title),
        updatedAt: new Date(),
      }).where(eq(user.id, existing.userId));
      await tx.update(member).set({
        scimExternalId: externalId ?? existing.externalId,
        status: active,
        department: clean(input.department),
        region: clean(input.region),
        team: clean(input.team),
        managerMemberId: manager?.memberId ?? null,
        updatedAt: new Date(),
        ...(input.roles && role && !isOwnerRole(existing.role) ? { role } : {}),
      }).where(eq(member.id, existing.memberId));
      if (active !== "active") await eraseMemberCalendarData(tx, workspaceId, existing.userId);
      return existing.memberId;
    }

    const userId = crypto.randomUUID();
    const newMemberId = crypto.randomUUID();
    await tx.insert(user).values({
      id: userId,
      name,
      email,
      emailVerified: true,
      jobTitle: clean(input.title),
    });
    await tx.insert(member).values({
      id: newMemberId,
      organizationId: workspaceId,
      userId,
      role: role ?? "recruiter",
      department: clean(input.department),
      region: clean(input.region),
      team: clean(input.team),
      managerMemberId: manager?.memberId ?? null,
      status: active,
      scimExternalId: externalId,
      createdAt: new Date(),
    });
    return newMemberId;
  });

  const row = await findMember(workspaceId, memberId);
  if (!row) throw new Error("Unable to provision SCIM user.");
  await logAuditEvent({
    workspaceId,
    actorEmail: "scim-provisioning",
    action: existing ? "scim.user_updated" : "scim.user_created",
    resourceType: "member",
    resourceId: row.memberId,
    metadata: { active, externalId: externalId ?? null },
  });
  return toScimUser(row, baseUrl);
}

export async function deactivateScimUser(workspaceId: string, id: string, baseUrl: string) {
  const row = await findMember(workspaceId, id);
  if (!row) return null;
  assertScimMayModifyMember(row, { active: false }, row.email.toLowerCase());
  await db.update(member).set({ status: "inactive", updatedAt: new Date() }).where(eq(member.id, id));
  await db.delete(session).where(eq(session.userId, row.userId));
  await eraseMemberCalendarData(db, workspaceId, row.userId);
  await logAuditEvent({
    workspaceId,
    actorEmail: "scim-provisioning",
    action: "scim.user_deactivated",
    resourceType: "member",
    resourceId: id,
    severity: "warning",
  });
  const updated = await findMember(workspaceId, id);
  return updated ? toScimUser(updated, baseUrl) : null;
}
