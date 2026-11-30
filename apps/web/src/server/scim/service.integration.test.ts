import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import { customRoles, db, member, user } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

import { listScimUsers, ScimError, upsertScimUser } from "./service";

const BASE = "https://example.test/api/scim/v2.0/ws";

describe.skipIf(!runPipelineIntegration)("SCIM users", () => {
  let fx: PipelineFixture;
  const extraUserIds: string[] = [];

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    for (const id of extraUserIds) await db.delete(user).where(eq(user.id, id));
    await fx?.cleanup();
  });

  it("creates, then answers 409 for a duplicate POST", async () => {
    const email = `scim-${fx.workspaceId}@example.test`;
    const created = await upsertScimUser(
      fx.workspaceId,
      { userName: email, externalId: "ext-1", displayName: "Scim One" },
      BASE,
      { mode: "create" },
    );
    extraUserIds.push(
      (await db.select({ id: member.userId }).from(member).where(eq(member.id, created.id)))[0]!.id,
    );
    for (const input of [
      { userName: email.toUpperCase() },
      { userName: "other@example.test", externalId: "ext-1" },
    ]) {
      await expect(
        upsertScimUser(fx.workspaceId, input, BASE, { mode: "create" }),
      ).rejects.toMatchObject({ status: 409, scimType: "uniqueness" });
    }
  });

  it("matches userName exactly (no wildcards) and supports externalId", async () => {
    const email = `scim-${fx.workspaceId}@example.test`;
    const exact = await listScimUsers(fx.workspaceId, BASE, 1, 10, `userName eq "${email.toUpperCase()}"`);
    expect(exact.totalResults).toBe(1);
    const wildcard = await listScimUsers(fx.workspaceId, BASE, 1, 10, 'userName eq "%@example.test"');
    expect(wildcard.totalResults).toBe(0);
    const byExternal = await listScimUsers(fx.workspaceId, BASE, 1, 10, 'externalId eq "ext-1"');
    expect(byExternal.totalResults).toBe(1);
    await expect(
      listScimUsers(fx.workspaceId, BASE, 1, 10, 'userName co "a"'),
    ).rejects.toBeInstanceOf(ScimError);
  });

  it("refuses to attach an account that exists outside the workspace", async () => {
    await expect(
      upsertScimUser(fx.workspaceId, { userName: `fixture-${fx.workspaceId.slice(8)}@example.test` }, BASE, { mode: "create" }),
    ).rejects.toMatchObject({ status: 409 });
  });

  describe("roles", () => {
    async function provision(tag: string, roles?: { value: string }[]) {
      const created = await upsertScimUser(
        fx.workspaceId,
        { userName: `scim-role-${tag}-${fx.workspaceId}@example.test`, roles },
        BASE,
        { mode: "create" },
      );
      const [row] = await db
        .select({ role: member.role, userId: member.userId })
        .from(member)
        .where(eq(member.id, created.id));
      extraUserIds.push(row!.userId);
      return row!.role;
    }

    it("provisions a built-in role and defaults to recruiter without one", async () => {
      expect(await provision("builtin", [{ value: "Hiring_Manager" }])).toBe("hiring_manager");
      expect(await provision("none")).toBe("recruiter");
    });

    it("maps a custom role of the workspace by key", async () => {
      await db.insert(customRoles).values({
        workspaceId: fx.workspaceId,
        key: "regional_sourcer",
        name: "Regional sourcer",
        permissions: ["candidates:view"],
      });
      expect(await provision("custom", [{ value: "Regional_Sourcer" }])).toBe("regional_sourcer");
    });

    it("refuses an unknown role and the owner role instead of guessing recruiter", async () => {
      for (const value of ["wizard", "owner"]) {
        await expect(
          upsertScimUser(
            fx.workspaceId,
            { userName: `scim-bad-${value}-${fx.workspaceId}@example.test`, roles: [{ value }] },
            BASE,
            { mode: "create" },
          ),
        ).rejects.toMatchObject({ status: 400, scimType: "invalidValue" });
      }
      const created = await db
        .select({ id: user.id })
        .from(user)
        .where(eq(user.email, `scim-bad-wizard-${fx.workspaceId}@example.test`));
      expect(created).toHaveLength(0);
    });

    it("does not change the role of an existing member when an update sends no roles", async () => {
      const email = `scim-role-keep-${fx.workspaceId}@example.test`;
      const created = await upsertScimUser(
        fx.workspaceId,
        { userName: email, roles: [{ value: "viewer" }] },
        BASE,
        { mode: "create" },
      );
      const [row] = await db.select({ userId: member.userId }).from(member).where(eq(member.id, created.id));
      extraUserIds.push(row!.userId);
      await upsertScimUser(fx.workspaceId, { userName: email, title: "Analyst" }, BASE, {
        mode: "update",
        memberId: created.id,
      });
      const [after] = await db.select({ role: member.role }).from(member).where(eq(member.id, created.id));
      expect(after?.role).toBe("viewer");
    });
  });
});
