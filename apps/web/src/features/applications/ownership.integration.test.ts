import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import {
  activityEvents,
  applications,
  auditLogs,
  customRoles,
  db,
  jobHiringTeam,
  notifications,
} from "@harly/db";

import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));

import { assignApplicationOwners } from "./ownership";
import { resolveDefaultApplicationOwner } from "./default-owner";

describe.skipIf(!runPipelineIntegration)("application owner (database)", () => {
  let fx: PipelineFixture;
  let otherJob: string;
  let otherStages: Awaited<ReturnType<PipelineFixture["addJob"]>>["stages"];
  let admin: string;
  let recruiter: string;
  let scoped: string;
  let noCandidates: string;
  const users: string[] = [];

  beforeAll(async () => {
    fx = await createPipelineFixture();
    const other = await fx.addJob();
    otherJob = other.jobId;
    otherStages = other.stages;
    const tag = randomUUID().slice(0, 6);
    await db.insert(customRoles).values([
      {
        workspaceId: fx.workspaceId,
        key: `rec-${tag}`,
        name: "Recruiter",
        permissions: ["candidates:view", "candidates:edit", "jobs:view"],
        scope: { jobAccess: "all", departments: [], regions: [] },
      },
      {
        workspaceId: fx.workspaceId,
        key: `scoped-${tag}`,
        name: "Scoped",
        permissions: ["candidates:view", "candidates:edit", "jobs:view"],
        scope: { jobAccess: "assigned", departments: [], regions: [] },
      },
      {
        workspaceId: fx.workspaceId,
        key: `viewer-${tag}`,
        name: "Viewer without view",
        permissions: ["jobs:view"],
        scope: { jobAccess: "all", departments: [], regions: [] },
      },
    ]);
    admin = await addMember(fx.workspaceId, "admin", "admin");
    recruiter = await addMember(fx.workspaceId, `rec-${tag}`, "recruiter");
    scoped = await addMember(fx.workspaceId, `scoped-${tag}`, "scoped");
    noCandidates = await addMember(fx.workspaceId, `viewer-${tag}`, "noview");
    users.push(admin, recruiter, scoped, noCandidates);
    // The scoped member is on the first job's hiring team only.
    await db.insert(jobHiringTeam).values({
      workspaceId: fx.workspaceId,
      jobId: fx.jobId,
      userId: scoped,
      role: "interviewer",
    });
  });

  afterAll(async () => {
    await fx?.cleanup();
    await removeUsers(users);
  });

  async function ownerOf(applicationId: string) {
    const [row] = await db
      .select({ ownerId: applications.ownerId })
      .from(applications)
      .where(eq(applications.id, applicationId));
    return row?.ownerId ?? null;
  }

  it("sets, changes and clears the owner, with activity, audit and a notification", async () => {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const result = await assignApplicationOwners({
      workspaceId: fx.workspaceId,
      actorUserId: admin,
      applicationIds: [applicationId],
      ownerId: recruiter,
    });
    expect(result.changed).toEqual([applicationId]);
    expect(await ownerOf(applicationId)).toBe(recruiter);

    const events = await db
      .select()
      .from(activityEvents)
      .where(and(eq(activityEvents.entityId, applicationId), eq(activityEvents.type, "application.owner_changed")));
    expect(events).toHaveLength(1);
    expect(events[0]?.actorId).toBe(admin);
    const notes = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, recruiter), eq(notifications.type, "application.assigned")));
    expect(notes).toHaveLength(1);
    const audits = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.resourceId, applicationId), eq(auditLogs.action, "application.owner_changed")));
    expect(audits).toHaveLength(1);

    const again = await assignApplicationOwners({
      workspaceId: fx.workspaceId,
      actorUserId: admin,
      applicationIds: [applicationId],
      ownerId: recruiter,
    });
    expect(again.changed).toEqual([]);
    expect(again.unchanged).toEqual([applicationId]);

    await assignApplicationOwners({
      workspaceId: fx.workspaceId,
      actorUserId: admin,
      applicationIds: [applicationId],
      ownerId: null,
    });
    expect(await ownerOf(applicationId)).toBeNull();
  });

  it("does not notify someone who assigns an application to themselves", async () => {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    await assignApplicationOwners({
      workspaceId: fx.workspaceId,
      actorUserId: recruiter,
      applicationIds: [applicationId],
      ownerId: recruiter,
    });
    const own = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, recruiter), eq(notifications.actorId, recruiter)));
    expect(own).toHaveLength(0);
  });

  it("assigns in bulk with one notification", async () => {
    const a = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const b = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const before = await db.select().from(notifications).where(eq(notifications.userId, admin));
    await assignApplicationOwners({
      workspaceId: fx.workspaceId,
      actorUserId: recruiter,
      applicationIds: [a.applicationId, b.applicationId],
      ownerId: admin,
    });
    expect(await ownerOf(a.applicationId)).toBe(admin);
    expect(await ownerOf(b.applicationId)).toBe(admin);
    const after = await db.select().from(notifications).where(eq(notifications.userId, admin));
    expect(after.length - before.length).toBe(1);
  });

  it("refuses an owner who cannot see the application's job or lacks candidate access", async () => {
    const onOther = await fx.addApplication({ stageId: otherStages.applied!.id, jobId: otherJob });
    // The scoped member is not on the other job's team.
    await expect(
      assignApplicationOwners({
        workspaceId: fx.workspaceId,
        actorUserId: admin,
        applicationIds: [onOther.applicationId],
        ownerId: scoped,
      }),
    ).rejects.toThrow(/cannot see/);
    await expect(
      assignApplicationOwners({
        workspaceId: fx.workspaceId,
        actorUserId: admin,
        applicationIds: [onOther.applicationId],
        ownerId: noCandidates,
      }),
    ).rejects.toThrow(/cannot see/);
    expect(await ownerOf(onOther.applicationId)).toBeNull();
  });

  it("answers 'not found' to an actor outside the application's job scope or without edit permission", async () => {
    const onOther = await fx.addApplication({ stageId: otherStages.applied!.id, jobId: otherJob });
    await expect(
      assignApplicationOwners({
        workspaceId: fx.workspaceId,
        actorUserId: scoped,
        applicationIds: [onOther.applicationId],
        ownerId: null,
      }),
    ).rejects.toThrow(/not found/i);
    const inScope = await fx.addApplication({ stageId: fx.stages.applied!.id });
    await expect(
      assignApplicationOwners({
        workspaceId: fx.workspaceId,
        actorUserId: noCandidates,
        applicationIds: [inScope.applicationId],
        ownerId: null,
      }),
    ).rejects.toThrow(/not found/i);
    // The scoped member may assign inside their job.
    await assignApplicationOwners({
      workspaceId: fx.workspaceId,
      actorUserId: scoped,
      applicationIds: [inScope.applicationId],
      ownerId: scoped,
    });
    expect(await ownerOf(inScope.applicationId)).toBe(scoped);
  });

  it("changes nothing when one application of a bulk is out of scope", async () => {
    const inScope = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const outScope = await fx.addApplication({ stageId: otherStages.applied!.id, jobId: otherJob });
    await expect(
      assignApplicationOwners({
        workspaceId: fx.workspaceId,
        actorUserId: scoped,
        applicationIds: [inScope.applicationId, outScope.applicationId],
        ownerId: scoped,
      }),
    ).rejects.toThrow();
    expect(await ownerOf(inScope.applicationId)).toBeNull();
  });

  it("defaults the owner from the job's single recruiter, else the manual creator, else nobody", async () => {
    const input = { workspaceId: fx.workspaceId, jobId: otherJob };
    // No recruiter yet.
    expect(await resolveDefaultApplicationOwner(db, { ...input, channel: "public_form" })).toBeNull();
    expect(await resolveDefaultApplicationOwner(db, { ...input, channel: "manual", actorUserId: admin })).toBe(admin);
    expect(await resolveDefaultApplicationOwner(db, { ...input, channel: "mcp", actorUserId: admin })).toBeNull();
    await db.insert(jobHiringTeam).values({
      workspaceId: fx.workspaceId,
      jobId: otherJob,
      userId: recruiter,
      role: "recruiter",
    });
    expect(await resolveDefaultApplicationOwner(db, { ...input, channel: "public_form" })).toBe(recruiter);
    expect(await resolveDefaultApplicationOwner(db, { ...input, channel: "manual", actorUserId: admin })).toBe(recruiter);
    await db.insert(jobHiringTeam).values({
      workspaceId: fx.workspaceId,
      jobId: otherJob,
      userId: admin,
      role: "recruiter",
    });
    // Two recruiters: ambiguous, so unassigned.
    expect(await resolveDefaultApplicationOwner(db, { ...input, channel: "manual", actorUserId: admin })).toBeNull();
  });
});
