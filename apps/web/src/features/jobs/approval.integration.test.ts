import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import {
  customRoles,
  db,
  jobApprovalRequests,
  jobHiringTeam,
  jobs,
  member,
  notifications,
  user,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

/**
 * Job approval against a real Postgres, with the real permission checks:
 * a recruiter asks, a hiring manager decides, approving publishes through the
 * lifecycle service, and every refusal comes back as a code.
 */
const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));
const webhook = vi.hoisted(() => ({ emitWebhookEvent: vi.fn(async () => undefined) }));

vi.mock("@/server/webhooks/emit", () => webhook);
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: vi.fn(async () => undefined) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: ctx.workspaceId, name: "Approvals", slug: "approvals" },
    user: { id: ctx.userId, email: `${ctx.userId}@example.test`, name: ctx.userId, image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  })),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));

import {
  cancelJobApproval,
  decideJobApproval,
  getJobApprovalSummary,
  listEligibleApprovers,
  reassignJobApproval,
  requestJobApproval,
} from "./approval";

describe.skipIf(!runPipelineIntegration)("job approval (database)", () => {
  let fx: PipelineFixture;
  const tag = randomUUID().slice(0, 8);
  const users = {
    recruiter: `recruiter-${tag}`,
    manager: `manager-${tag}`,
    otherManager: `manager2-${tag}`,
    viewer: `viewer-${tag}`,
  };

  function actAs(userId: string, roleKey: string) {
    ctx.userId = userId;
    ctx.roleKey = roleKey;
  }

  beforeAll(async () => {
    fx = await createPipelineFixture();
    ctx.workspaceId = fx.workspaceId;
    const roles: Array<[string, string]> = [
      [users.recruiter, "recruiter"],
      [users.manager, "hiring_manager"],
      [users.otherManager, "hiring_manager"],
      [users.viewer, "viewer"],
    ];
    for (const [id, role] of roles) {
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
        role,
        status: "active",
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }
  });
  afterAll(async () => {
    await fx?.cleanup();
    for (const id of Object.values(users)) await db.delete(user).where(eq(user.id, id));
  });
  beforeEach(() => {
    webhook.emitWebhookEvent.mockClear();
  });

  async function draft(overrides: Partial<typeof jobs.$inferInsert> = {}) {
    const { jobId } = await fx.addJob();
    await db
      .update(jobs)
      .set({ status: "draft", publishedAt: null, ...overrides })
      .where(eq(jobs.id, jobId));
    return jobId;
  }

  async function request(jobId: string, approverId = users.manager) {
    actAs(users.recruiter, "recruiter");
    return requestJobApproval({ jobId, approverId });
  }

  it("lists only members who can approve the job, never the requester", async () => {
    const jobId = await draft();
    const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));

    const approvers = await listEligibleApprovers(fx.workspaceId, job!, users.manager);

    const ids = approvers.map((approver) => approver.userId);
    expect(ids).toContain(users.otherManager);
    expect(ids).not.toContain(users.manager);
    expect(ids).not.toContain(users.recruiter);
    expect(ids).not.toContain(users.viewer);
  });

  it("a recruiter can request approval and the notification names the job", async () => {
    const jobId = await draft({ title: "Staff Engineer" });

    const result = await request(jobId);

    expect(result).toMatchObject({ ok: true, existing: false });
    const [note] = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, users.manager), eq(notifications.type, "job.approval_requested")));
    expect(note?.title).toContain("Staff Engineer");
    expect(note?.title).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
  });

  it("returns the same request when one is already pending", async () => {
    const jobId = await draft();
    const first = await request(jobId);
    const second = await request(jobId, users.otherManager);

    expect(second).toMatchObject({ ok: true, existing: true });
    if (first.ok && second.ok) expect(second.request.id).toBe(first.request.id);
  });

  it("refuses unpublishable drafts, bad approvers and non-drafts with a code", async () => {
    const noContent = await draft({ description: "" });
    await expect(request(noContent)).resolves.toEqual({ ok: false, code: "descriptionRequired" });

    const expired = await draft({ validThrough: new Date(Date.now() - 60_000) });
    await expect(request(expired)).resolves.toEqual({ ok: false, code: "validThroughPast" });

    const jobId = await draft();
    await expect(request(jobId, users.recruiter)).resolves.toEqual({
      ok: false,
      code: "approverIsRequester",
    });
    await expect(request(jobId, users.viewer)).resolves.toEqual({
      ok: false,
      code: "approverNotEligible",
    });

    await db.update(jobs).set({ status: "open" }).where(eq(jobs.id, jobId));
    await expect(request(jobId)).resolves.toEqual({ ok: false, code: "jobNotDraft" });
  });

  it("approving publishes the job and tells the requester", async () => {
    const jobId = await draft({ title: "Data Engineer" });
    const requested = await request(jobId);
    if (!requested.ok) throw new Error("request failed");

    actAs(users.manager, "hiring_manager");
    const decided = await decideJobApproval({
      requestId: requested.request.id,
      decision: "approved",
      comment: "Looks good",
    });

    expect(decided).toMatchObject({ ok: true });
    const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
    expect(job).toMatchObject({ status: "open" });
    expect(job?.publishedAt).toBeInstanceOf(Date);
    expect(webhook.emitWebhookEvent).toHaveBeenCalledWith(
      fx.workspaceId,
      "job.published",
      expect.anything(),
      expect.anything(),
    );
    const [note] = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, users.recruiter), eq(notifications.type, "job.approval_approved")));
    expect(note?.title).toContain("Data Engineer");

    // It can be decided once.
    await expect(
      decideJobApproval({ requestId: requested.request.id, decision: "rejected", comment: "x" }),
    ).resolves.toEqual({ ok: false, code: "approvalAlreadyDecided" });
  });

  it("only the assigned approver decides, and a rejection needs a reason", async () => {
    const jobId = await draft();
    const requested = await request(jobId);
    if (!requested.ok) throw new Error("request failed");

    actAs(users.otherManager, "hiring_manager");
    await expect(
      decideJobApproval({ requestId: requested.request.id, decision: "approved" }),
    ).resolves.toEqual({ ok: false, code: "notAssignedApprover" });

    actAs(users.manager, "hiring_manager");
    await expect(
      decideJobApproval({ requestId: requested.request.id, decision: "rejected" }),
    ).resolves.toEqual({ ok: false, code: "commentRequired" });

    await expect(
      decideJobApproval({
        requestId: requested.request.id,
        decision: "rejected",
        comment: "Add the salary range",
      }),
    ).resolves.toMatchObject({ ok: true });
    const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
    expect(job?.status).toBe("draft");

    actAs(users.recruiter, "recruiter");
    const summary = await getJobApprovalSummary(jobId);
    expect(summary.pending).toBeNull();
    expect(summary.last).toMatchObject({ status: "rejected", comment: "Add the salary range" });
  });

  it("an approval that can no longer publish stays pending", async () => {
    const jobId = await draft();
    const requested = await request(jobId);
    if (!requested.ok) throw new Error("request failed");
    // The description is emptied after the request was made.
    await db.update(jobs).set({ description: "" }).where(eq(jobs.id, jobId));

    actAs(users.manager, "hiring_manager");
    const result = await decideJobApproval({
      requestId: requested.request.id,
      decision: "approved",
    });

    expect(result).toEqual({ ok: false, code: "descriptionRequired" });
    const [stored] = await db
      .select()
      .from(jobApprovalRequests)
      .where(eq(jobApprovalRequests.id, requested.request.id));
    expect(stored?.status).toBe("pending");
  });

  it("the requester can reassign and withdraw; others cannot", async () => {
    const jobId = await draft();
    const requested = await request(jobId);
    if (!requested.ok) throw new Error("request failed");

    actAs(users.otherManager, "hiring_manager");
    await expect(cancelJobApproval({ requestId: requested.request.id })).resolves.toEqual({
      ok: false,
      code: "approvalNotAllowed",
    });

    actAs(users.recruiter, "recruiter");
    await expect(
      reassignJobApproval({ requestId: requested.request.id, approverId: users.otherManager }),
    ).resolves.toMatchObject({ ok: true });
    const summary = await getJobApprovalSummary(jobId);
    expect(summary.pending?.approverId).toBe(users.otherManager);

    await expect(cancelJobApproval({ requestId: requested.request.id })).resolves.toMatchObject({
      ok: true,
    });
    await expect(cancelJobApproval({ requestId: requested.request.id })).resolves.toEqual({
      ok: false,
      code: "approvalAlreadyDecided",
    });
    expect((await getJobApprovalSummary(jobId)).last?.status).toBe("cancelled");
  });

  it("an approver limited to assigned jobs is eligible only for jobs they are on", async () => {
    const scopedUser = `scoped-${tag}`;
    const roleKey = `assigned-approver-${tag}`;
    await db.insert(user).values({
      id: scopedUser,
      name: scopedUser,
      email: `${scopedUser}@example.test`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.insert(member).values({
      id: `member-${scopedUser}`,
      organizationId: fx.workspaceId,
      userId: scopedUser,
      role: roleKey,
      status: "active",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: roleKey,
      name: roleKey,
      permissions: ["jobs:view", "jobs:approve"],
      scope: { jobAccess: "assigned", departments: [], regions: [] },
    });
    try {
      const jobId = await draft();
      const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));

      const before = await listEligibleApprovers(fx.workspaceId, job!);
      expect(before.map((approver) => approver.userId)).not.toContain(scopedUser);

      await db.insert(jobHiringTeam).values({
        workspaceId: fx.workspaceId,
        jobId,
        userId: scopedUser,
        role: "hiring_manager",
      });
      const after = await listEligibleApprovers(fx.workspaceId, job!);
      expect(after.map((approver) => approver.userId)).toContain(scopedUser);
    } finally {
      await db.delete(user).where(eq(user.id, scopedUser));
    }
  });
});
