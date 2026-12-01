import { beforeEach, describe, expect, it, vi } from "vitest";

const rows = vi.hoisted(() => ({ byKey: new Map<string, unknown>() }));

vi.mock("server-only", () => ({}));
vi.mock("drizzle-orm", () => ({
  and: (...parts: unknown[]) => parts,
  eq: (_column: unknown, value: unknown) => value,
}));
vi.mock("@harly/db", () => {
  // select().from().where([workspaceId, key]).limit() → the custom_roles row
  // stored under that key, if any.
  const select = () => ({
    from: () => ({
      where: (where: unknown[]) => ({
        limit: async () => {
          const key = where[1] as string;
          const row = rows.byKey.get(key);
          return row ? [row] : [];
        },
      }),
    }),
  });
  return { db: { select }, customRoles: {}, member: {} };
});

import {
  BUILTIN_ROLE_PERMISSIONS,
  effectiveRoleKey,
} from "@/features/workspaces/permissions";
import {
  getRolePermissions,
  getRolePolicy,
} from "@/features/workspaces/member-permissions";

describe("effectiveRoleKey", () => {
  it("keeps built-in and custom role keys", () => {
    expect(effectiveRoleKey("owner")).toBe("owner");
    expect(effectiveRoleKey("interviewer", ["talent-partner"])).toBe("interviewer");
    expect(effectiveRoleKey("talent-partner", ["talent-partner"])).toBe("talent-partner");
  });

  it("maps the legacy member key to recruiter", () => {
    expect(effectiveRoleKey("member")).toBe("recruiter");
    expect(effectiveRoleKey("member", ["talent-partner"])).toBe("recruiter");
  });

  it("lets a custom role saved under a legacy key win over the alias", () => {
    expect(effectiveRoleKey("member", ["member"])).toBe("member");
  });

  it("returns unknown keys unchanged", () => {
    expect(effectiveRoleKey("deleted-role")).toBe("deleted-role");
  });
});

describe("legacy member permissions", () => {
  beforeEach(() => rows.byKey.clear());

  it("resolves to the built-in recruiter permissions", async () => {
    await expect(getRolePermissions("ws-1", "member")).resolves.toEqual(
      BUILTIN_ROLE_PERMISSIONS.recruiter,
    );
  });

  it("follows an override saved for the recruiter role", async () => {
    rows.byKey.set("recruiter", {
      permissions: ["jobs:view", "candidates:view"],
      scope: { jobAccess: "assigned", departments: [], regions: [] },
      updatedAt: new Date("2027-01-01T00:00:00Z"),
    });
    await expect(getRolePermissions("ws-1", "member")).resolves.toEqual([
      "jobs:view",
      "candidates:view",
    ]);
    const policy = await getRolePolicy("ws-1", "member");
    expect(policy.scope.jobAccess).toBe("assigned");
  });

  it("uses a custom role saved under the member key instead", async () => {
    rows.byKey.set("member", {
      permissions: ["jobs:view"],
      scope: {},
      updatedAt: new Date("2027-01-01T00:00:00Z"),
    });
    await expect(getRolePermissions("ws-1", "member")).resolves.toEqual(["jobs:view"]);
  });

  it("still grants nothing to an unknown key", async () => {
    await expect(getRolePermissions("ws-1", "deleted-role")).resolves.toEqual([]);
  });
});
