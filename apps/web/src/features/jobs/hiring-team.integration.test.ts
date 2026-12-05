import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import { db, jobHiringTeam, member, notifications, user } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));

vi.mock("@/lib/audit-log", () => ({ logAuditEvent: vi.fn(async () => undefined) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: ctx.workspaceId, name: "Team", slug: "team" },
    user: { id: ctx.userId, email: `${ctx.userId}@example.test`, name: ctx.userId, image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  })),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));

import {
  addHiringTeamMember,
  removeHiringTeamMember,
  updateHiringTeamRole,
} from "./hiring-team-actions";

describe.skipIf(!runPipelineIntegration)("hiring team (database)", () => {
  let fx: PipelineFixture;
  const tag = randomUUID().slice(0, 8);
  const people = {
    active: `active-${tag}`,
    suspended: `suspended-${tag}`,
    viewer: `viewer-${tag}`,
  };

  beforeAll(async () => {
    fx = await createPipelineFixture();
    ctx.workspaceId = fx.workspaceId;
    // The fixture owner runs the actions and is the job's recruiter.
    ctx.userId = fx.userId;
    await db.insert(member).values({
      id: `member-${fx.userId}`,
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "owner",
      status: "active",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.insert(jobHiringTeam).values({
      workspaceId: fx.workspaceId,
      jobId: fx.jobId,
      userId: fx.userId,
      role: "recruiter",
    });
    for (const [key, id] of Object.entries(people)) {
      await db.insert(user).values({
        id,
        name: id,
        email: `${id}@example.test`,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      await db.insert(member).values({
        id: `member-${id}`,
        organizationId: fx.workspaceId,
        userId: id,
        role: key === "viewer" ? "viewer" : "recruiter",
        status: key === "suspended" ? "suspended" : "active",
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }
  });
  afterAll(async () => {
    await fx?.cleanup();
    for (const id of Object.values(people)) await db.delete(user).where(eq(user.id, id));
  });

  const team = () =>
    db.select().from(jobHiringTeam).where(eq(jobHiringTeam.jobId, fx.jobId));

  it("adds an active member, tells them, and changes the role when they are already on the team", async () => {
    await expect(
      addHiringTeamMember({ jobId: fx.jobId, userId: people.active, role: "interviewer" }),
    ).resolves.toEqual({ success: true });
    const [note] = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, people.active), eq(notifications.type, "job.team_added")));
    expect(note?.href).toBe(`/dashboard/jobs/${fx.jobId}`);

    // Adding again as someone else updates the role instead of pretending to.
    await expect(
      addHiringTeamMember({ jobId: fx.jobId, userId: people.active, role: "hiring_manager" }),
    ).resolves.toEqual({ success: true });
    const rows = (await team()).filter((row) => row.userId === people.active);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.role).toBe("hiring_manager");
  });

  it("refuses a member who is not active in the workspace", async () => {
    await expect(
      addHiringTeamMember({ jobId: fx.jobId, userId: people.suspended, role: "interviewer" }),
    ).resolves.toMatchObject({ success: false, code: "memberNotInWorkspace" });
    expect((await team()).map((row) => row.userId)).not.toContain(people.suspended);
  });

  it("keeps at least one recruiter: the last one cannot be removed or demoted", async () => {
    const [recruiter] = (await team()).filter((row) => row.userId === fx.userId);

    await expect(
      removeHiringTeamMember({ id: recruiter!.id, jobId: fx.jobId }),
    ).resolves.toMatchObject({ success: false, code: "lastRecruiter" });
    await expect(
      updateHiringTeamRole({ id: recruiter!.id, jobId: fx.jobId, role: "interviewer" }),
    ).resolves.toMatchObject({ success: false, code: "lastRecruiter" });

    // With a second recruiter the first can be demoted.
    await addHiringTeamMember({ jobId: fx.jobId, userId: people.active, role: "recruiter" });
    await expect(
      updateHiringTeamRole({ id: recruiter!.id, jobId: fx.jobId, role: "interviewer" }),
    ).resolves.toEqual({ success: true });
    // ...and now the other one is the last.
    const [other] = (await team()).filter((row) => row.userId === people.active);
    await expect(
      removeHiringTeamMember({ id: other!.id, jobId: fx.jobId }),
    ).resolves.toMatchObject({ success: false, code: "lastRecruiter" });
  });

  it("reports a refusal as not permitted, not as a failed save", async () => {
    ctx.userId = people.viewer;
    ctx.roleKey = "viewer";
    try {
      await expect(
        addHiringTeamMember({ jobId: fx.jobId, userId: people.active, role: "interviewer" }),
      ).resolves.toMatchObject({ success: false, code: "notPermitted" });
    } finally {
      ctx.userId = fx.userId;
      ctx.roleKey = "owner";
    }
  });
});
