import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

import { and, eq, inArray } from "drizzle-orm";

import {
  customRoles,
  db,
  interviews,
  jobApprovalRequests,
  jobStages,
  offerApprovals,
  offers,
  sampleDataItems,
  tasks,
} from "@harly/db";

import {
  createAuthorizationFixture,
  type ActorKey,
  type AuthorizationFixture,
} from "@/test-support/authorization-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({
  workspaceId: "",
  userId: "",
  roleKey: "owner",
}));

vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: ctx.workspaceId, name: "Auth", slug: "auth" },
    user: { id: ctx.userId, email: "auth@example.test", name: "Auth User", image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  })),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));

import {
  getCandidatesNeedingReview,
  getDashboardWidgetAccess,
  getHiringPerformance,
  getInbox,
  getJobsAtRisk,
  getMyDashboardTasks,
  getOffersOut,
  getPipelineOverview,
  getTodayInterviews,
  pctDelta,
} from "./widgets";

describe.skipIf(!runPipelineIntegration)("dashboard widgets: permission and scope (database)", () => {
  let fx: AuthorizationFixture;
  const taskTitle = `Scoped task ${randomUUID().slice(0, 8)}`;

  function actAs(key: ActorKey | "owner") {
    ctx.workspaceId = fx.workspaceId;
    if (key === "owner") {
      ctx.userId = fx.users.full;
      ctx.roleKey = "owner";
      return;
    }
    ctx.userId = fx.users[key];
    ctx.roleKey = fx.roleKeys[key];
  }

  beforeAll(async () => {
    fx = await createAuthorizationFixture();
    await db.insert(tasks).values({
      workspaceId: fx.workspaceId,
      title: taskTitle,
      ownerId: fx.users.scoped,
      createdById: fx.users.scoped,
      status: "pending",
    });
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  beforeEach(() => {
    ctx.workspaceId = fx.workspaceId;
  });

  it("omits each home widget the caller cannot see", async () => {
    actAs("plain");
    await expect(getDashboardWidgetAccess()).resolves.toEqual({
      reviewCandidates: false,
      todayInterviews: false,
      scheduling: false,
      pipeline: false,
      noMovement: false,
      approvals: false,
      offers: false,
      jobsAtRisk: false,
      tasks: false,
      performance: false,
    });

    actAs("scoped");
    await expect(getDashboardWidgetAccess()).resolves.toEqual({
      reviewCandidates: true,
      todayInterviews: true,
      scheduling: false,
      pipeline: true,
      noMovement: true,
      approvals: true,
      // Recruiters without an offer permission do not see offer terms.
      offers: false,
      jobsAtRisk: true,
      tasks: true,
      // Canonical metrics are workspace-wide, so a restricted caller never sees them.
      performance: false,
    });

    actAs("full");
    await expect(getDashboardWidgetAccess()).resolves.toMatchObject({ performance: true });
  });

  it("review widget: unauthorized gets nothing, scoped sees in-scope applications only", async () => {
    actAs("plain");
    await expect(getCandidatesNeedingReview()).resolves.toEqual({
      total: 0,
      waitingOverWeek: 0,
      items: [],
    });

    actAs("scoped");
    const scoped = await getCandidatesNeedingReview();
    expect(scoped.items.map((row) => row.candidateId)).toEqual([fx.candidateA]);
    // The count is the real total, not the number of rows shown.
    expect(scoped.total).toBe(scoped.items.length);

    actAs("full");
    const full = (await getCandidatesNeedingReview()).items.map((row) => row.candidateId);
    expect(full).toEqual(expect.arrayContaining([fx.candidateA, fx.candidateB]));
  });

  it("interviews widget: unauthorized gets nothing, an interviewer sees only their own on assigned jobs, a manager sees all", async () => {
    actAs("plain");
    await expect(getTodayInterviews()).resolves.toMatchObject({ total: 0, items: [] });

    // An interviewer (feedback permission only) sees the interviews they are on.
    actAs("scoped");
    await expect(getTodayInterviews()).resolves.toMatchObject({ total: 0, mine: true });
    await db
      .update(interviews)
      .set({ interviewerId: fx.users.scoped })
      .where(eq(interviews.workspaceId, fx.workspaceId));
    try {
      // Both interviews are theirs, but only the one on their assigned job is in scope.
      await expect(getTodayInterviews()).resolves.toMatchObject({ total: 1 });
    } finally {
      await db.update(interviews).set({ interviewerId: null }).where(eq(interviews.workspaceId, fx.workspaceId));
    }

    // Someone who manages interviews sees the whole workspace.
    actAs("owner");
    await expect(getTodayInterviews()).resolves.toMatchObject({ total: 2, mine: false });
  });

  it("interviews widget: canceled interviews are not counted", async () => {
    actAs("owner");
    const rows = await db.select({ id: interviews.id }).from(interviews).where(eq(interviews.workspaceId, fx.workspaceId));
    await db.update(interviews).set({ status: "canceled" }).where(eq(interviews.workspaceId, fx.workspaceId));
    try {
      await expect(getTodayInterviews()).resolves.toMatchObject({ total: 0, items: [] });
    } finally {
      await db.update(interviews).set({ status: "scheduled" }).where(eq(interviews.workspaceId, fx.workspaceId));
    }
    expect(rows.length).toBeGreaterThan(0);
    await expect(getTodayInterviews()).resolves.toMatchObject({ total: 2 });
  });

  it("interviews widget: an ended interview moves from today's schedule to needs-an-outcome, never both", async () => {
    actAs("owner");
    const before = await getTodayInterviews();
    expect(before.upcoming.total).toBe(2);
    expect(before.unclosed.total).toBe(0);

    const [first] = await db
      .select({ id: interviews.id, scheduledAt: interviews.scheduledAt })
      .from(interviews)
      .where(eq(interviews.workspaceId, fx.workspaceId))
      .limit(1);
    // Ended a minute ago, still on today's local date for any realistic run.
    const endedStart = new Date(Date.now() - 46 * 60_000);
    await db.update(interviews).set({ scheduledAt: endedStart, durationMins: 45 }).where(eq(interviews.id, first!.id));
    try {
      const after = await getTodayInterviews();
      const upcomingIds = after.upcoming.items.map((item) => item.id);
      const unclosedIds = after.unclosed.items.map((item) => item.id);
      expect(unclosedIds).toContain(first!.id);
      expect(upcomingIds).not.toContain(first!.id);
      expect(upcomingIds.filter((id) => unclosedIds.includes(id))).toEqual([]);
    } finally {
      await db.update(interviews).set({ scheduledAt: first!.scheduledAt }).where(eq(interviews.id, first!.id));
    }
  });

  it("pipeline widget: unauthorized gets an empty overview, scoped sees assigned open jobs only", async () => {
    actAs("plain");
    await expect(getPipelineOverview()).resolves.toMatchObject({ jobs: [], selected: null });

    actAs("scoped");
    const scoped = await getPipelineOverview();
    const scopedJobIds = scoped.jobs.map((job) => job.id);
    expect(scopedJobIds).toEqual(expect.arrayContaining([fx.jobA, fx.jobAssignedEmpty]));
    expect(scopedJobIds).not.toContain(fx.jobB);
    expect(scopedJobIds).not.toContain(fx.jobUnassignedEmpty);
    expect(scoped.selected?.id).not.toBe(fx.jobB);

    actAs("full");
    const full = await getPipelineOverview(fx.jobB);
    expect(full.jobs.map((job) => job.id)).toEqual(expect.arrayContaining([fx.jobB, fx.jobUnassignedEmpty]));
    expect(full.selected?.id).toBe(fx.jobB);
  });

  it("includes only tracked sample drafts, while respecting job scope", async () => {
    actAs("full");
    expect((await getPipelineOverview(fx.jobDraft)).jobs.map((job) => job.id)).not.toContain(fx.jobDraft);
    const [tracking] = await db.insert(sampleDataItems).values({
      workspaceId: fx.workspaceId, entityType: "job", entityId: fx.jobDraft, batchId: randomUUID(),
    }).returning({ id: sampleDataItems.id });
    try {
      const full = await getPipelineOverview(fx.jobDraft);
      expect(full.selected?.id).toBe(fx.jobDraft);
      actAs("scoped");
      expect((await getPipelineOverview(fx.jobDraft)).jobs.map((job) => job.id)).not.toContain(fx.jobDraft);
    } finally {
      await db.delete(sampleDataItems).where(eq(sampleDataItems.id, tracking.id));
    }
  });

  it("pipeline stages exclude archived stages", async () => {
    actAs("full");
    const overview = await getPipelineOverview(fx.jobA);
    expect(overview.stages.map((stage) => stage.name)).not.toContain(fx.archivedStageName);
  });

  it("funnel hides the rejected lane by stage kind, not by its name", async () => {
    // Job with no applications, so the lane changes are isolated to this test.
    const [rejectedLane] = await db
      .select({ id: jobStages.id })
      .from(jobStages)
      .where(
        and(
          eq(jobStages.jobId, fx.jobUnassignedEmpty),
          eq(jobStages.kind, "rejected"),
        ),
      );
    await db.update(jobStages).set({ name: "Not a fit" }).where(eq(jobStages.id, rejectedLane!.id));
    await db.insert(jobStages).values({
      workspaceId: fx.workspaceId,
      jobId: fx.jobUnassignedEmpty,
      name: "Rejected",
      kind: "custom",
      order: 90,
    });

    actAs("full");
    const names = (await getPipelineOverview(fx.jobUnassignedEmpty)).stages.map((stage) => stage.name);
    expect(names).not.toContain("Not a fit");
    expect(names).toContain("Rejected");
  });

  it("approvals waiting: unauthorized gets nothing, only requests assigned to the viewer on in-scope draft jobs are listed", async () => {
    // A pending request on the Sales draft job, assigned to the unrestricted user.
    const [mine] = await db
      .insert(jobApprovalRequests)
      .values({ workspaceId: fx.workspaceId, jobId: fx.jobDraft, requesterId: fx.users.plain, approverId: fx.users.full })
      .returning({ id: jobApprovalRequests.id });

    actAs("plain");
    await expect(getInbox()).resolves.toEqual({ total: 0, items: [] });

    actAs("scoped");
    expect((await getInbox()).items).toEqual([]);

    actAs("full");
    const full = await getInbox();
    expect(full.items).toEqual([
      expect.objectContaining({ id: mine!.id, kind: "job", href: `/dashboard/jobs/${fx.jobDraft}` }),
    ]);
    expect(full.total).toBe(1);

    // A draft job with no request (the old design listed every draft) is not waiting on anyone.
    await db.delete(jobApprovalRequests).where(eq(jobApprovalRequests.id, mine!.id));
    await expect(getInbox()).resolves.toMatchObject({ total: 0, items: [] });
  });

  it("approvals waiting: a decided or reassigned request is not listed", async () => {
    const rows = await db
      .insert(jobApprovalRequests)
      .values([
        { workspaceId: fx.workspaceId, jobId: fx.jobDraft, requesterId: fx.users.plain, approverId: fx.users.scoped, status: "cancelled" },
        { workspaceId: fx.workspaceId, jobId: fx.jobDraft, requesterId: fx.users.plain, approverId: fx.users.plain },
      ])
      .returning({ id: jobApprovalRequests.id });
    try {
      actAs("full");
      expect((await getInbox()).total).toBe(0);
    } finally {
      for (const row of rows) await db.delete(jobApprovalRequests).where(eq(jobApprovalRequests.id, row.id));
    }
  });

  it("approvals waiting: pending offer approvals need offers:approve, job scope, and someone else's request", async () => {
    const approverKey = `offer-approver-${fx.workspaceId.slice(0, 8)}`;
    const scopedApproverKey = `${approverKey}-scoped`;
    await db.insert(customRoles).values([
      {
        workspaceId: fx.workspaceId,
        key: approverKey,
        name: "Offer approver",
        permissions: ["candidates:view", "jobs:view", "offers:approve"],
        scope: { jobAccess: "all", departments: [], regions: [] },
      },
      {
        workspaceId: fx.workspaceId,
        key: scopedApproverKey,
        name: "Scoped offer approver",
        permissions: ["candidates:view", "jobs:view", "offers:approve"],
        scope: { jobAccess: "assigned", departments: [], regions: [] },
      },
    ]);
    const [onA, onB] = await db
      .insert(offers)
      .values([
        { workspaceId: fx.workspaceId, applicationId: fx.applicationAB.onA, candidateId: fx.candidateAB, jobId: fx.jobA, title: "Offer on A", createdById: fx.users.full },
        { workspaceId: fx.workspaceId, applicationId: fx.applicationAB.onB, candidateId: fx.candidateAB, jobId: fx.jobB, title: "Offer on B", createdById: fx.users.full },
      ])
      .returning({ id: offers.id });
    await db.insert(offerApprovals).values([
      { workspaceId: fx.workspaceId, offerId: onA!.id, status: "pending", requestedById: fx.users.full, termsHash: "h" },
      { workspaceId: fx.workspaceId, offerId: onB!.id, status: "pending", requestedById: fx.users.full, termsHash: "h" },
    ]);

    // Without offers:approve nothing is listed, even for an unrestricted recruiter.
    actAs("full");
    expect((await getInbox()).items.filter((item) => item.kind === "offer")).toEqual([]);

    ctx.userId = fx.users.plain;
    ctx.roleKey = approverKey;
    const all = await getInbox();
    expect(all.items.filter((item) => item.kind === "offer").map((item) => item.subtitle).sort()).toEqual(["Offer on A", "Offer on B"]);
    expect(all.items.find((item) => item.subtitle === "Offer on A")).toMatchObject({
      href: `/dashboard/candidates/${fx.candidateAB}?application=${fx.applicationAB.onA}`,
    });

    ctx.userId = fx.users.scoped;
    ctx.roleKey = scopedApproverKey;
    const scoped = await getInbox();
    expect(scoped.items.map((item) => item.subtitle)).toEqual(["Offer on A"]);

    // The requester never approves their own request.
    ctx.userId = fx.users.full;
    ctx.roleKey = approverKey;
    expect((await getInbox()).total).toBe(0);
  });

  it("offers out: only sent offers, closest respond-by first, offer permission and job scope required", async () => {
    const readerKey = `offer-reader-${fx.workspaceId.slice(0, 8)}`;
    const scopedReaderKey = `${readerKey}-scoped`;
    await db.insert(customRoles).values([
      {
        workspaceId: fx.workspaceId,
        key: readerKey,
        name: "Offer manager",
        permissions: ["candidates:view", "jobs:view", "offers:manage"],
        scope: { jobAccess: "all", departments: [], regions: [] },
      },
      {
        workspaceId: fx.workspaceId,
        key: scopedReaderKey,
        name: "Scoped offer manager",
        permissions: ["candidates:view", "jobs:view", "offers:manage"],
        scope: { jobAccess: "assigned", departments: [], regions: [] },
      },
    ]);
    // Start from no offers (earlier tests leave drafts on these applications).
    await db.delete(offers).where(eq(offers.workspaceId, fx.workspaceId));
    const day = 86_400_000;
    const now = Date.now();
    const created = await db
      .insert(offers)
      .values([
        { workspaceId: fx.workspaceId, applicationId: fx.applicationAB.onA, candidateId: fx.candidateAB, jobId: fx.jobA, title: "Out later", status: "sent", sentAt: new Date(now - day), expiresAt: new Date(now + 10 * day), createdById: fx.users.full },
        { workspaceId: fx.workspaceId, applicationId: fx.applicationAB.onB, candidateId: fx.candidateAB, jobId: fx.jobB, title: "Out soon", status: "sent", sentAt: new Date(now - day), expiresAt: new Date(now + 2 * day - 60_000), createdById: fx.users.full },
        { workspaceId: fx.workspaceId, applicationId: fx.applicationAB.onA, candidateId: fx.candidateAB, jobId: fx.jobA, title: "Already accepted", status: "accepted", createdById: fx.users.full },
      ])
      .returning({ id: offers.id });
    try {
      actAs("full");
      await expect(getOffersOut()).resolves.toEqual({ total: 0, expiringSoon: 0, items: [] });

      ctx.userId = fx.users.plain;
      ctx.roleKey = readerKey;
      const all = await getOffersOut();
      expect(all.total).toBe(2);
      expect(all.expiringSoon).toBe(1);
      const href = (applicationId: string) => `/dashboard/candidates/${fx.candidateAB}?application=${applicationId}`;
      expect(all.items.map((item) => item.href)).toEqual([href(fx.applicationAB.onB), href(fx.applicationAB.onA)]);
      expect(all.items[0]).toMatchObject({ daysLeft: 2, pastDeadline: false });

      ctx.userId = fx.users.scoped;
      ctx.roleKey = scopedReaderKey;
      const scoped = await getOffersOut();
      expect(scoped.items.map((item) => item.href)).toEqual([href(fx.applicationAB.onA)]);
    } finally {
      await db.delete(offers).where(inArray(offers.id, created.map((row) => row.id)));
    }
  });

  it("tasks widget: unauthorized gets nothing, the owner sees their own task", async () => {
    actAs("plain");
    await expect(getMyDashboardTasks()).resolves.toEqual({ total: 0, dueNow: 0, items: [] });

    actAs("scoped");
    const mine = await getMyDashboardTasks();
    expect(mine.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ title: taskTitle })]),
    );
    expect(mine.total).toBeGreaterThanOrEqual(mine.items.length);
  });

  it("hiring performance: unauthorized and restricted callers are refused, unrestricted callers see it", async () => {
    actAs("plain");
    await expect(getHiringPerformance()).rejects.toThrow("You do not have access to hiring performance.");

    actAs("scoped");
    await expect(getHiringPerformance()).rejects.toThrow("You do not have access to hiring performance.");

    actAs("full");
    await expect(getHiringPerformance()).resolves.toMatchObject({ rangeLabel: "Last 14 days" });
  });

  it("jobs at risk: unauthorized gets nothing, scoped sees assigned jobs only", async () => {
    actAs("plain");
    await expect(getJobsAtRisk()).resolves.toEqual([]);

    actAs("scoped");
    const scoped = (await getJobsAtRisk()).map((job) => job.id);
    expect(scoped).toContain(fx.jobAssignedEmpty);
    expect(scoped).not.toContain(fx.jobUnassignedEmpty);

    actAs("full");
    const full = (await getJobsAtRisk()).map((job) => job.id);
    expect(full).toEqual(expect.arrayContaining([fx.jobAssignedEmpty, fx.jobUnassignedEmpty]));
  });

  it("tracked sample jobs are neither at risk nor waiting for approval", async () => {
    actAs("full");
    await db.insert(sampleDataItems).values([
      { workspaceId: fx.workspaceId, entityType: "job", entityId: fx.jobAssignedEmpty, batchId: randomUUID() },
      { workspaceId: fx.workspaceId, entityType: "job", entityId: fx.jobDraft, batchId: randomUUID() },
    ]);
    const [request] = await db
      .insert(jobApprovalRequests)
      .values({ workspaceId: fx.workspaceId, jobId: fx.jobDraft, requesterId: fx.users.plain, approverId: fx.users.full })
      .returning({ id: jobApprovalRequests.id });
    try {
      expect((await getJobsAtRisk()).map((job) => job.id)).not.toContain(fx.jobAssignedEmpty);
      const inbox = await getInbox();
      expect(inbox.items.map((item) => item.id)).not.toContain(request!.id);
    } finally {
      await db.delete(sampleDataItems).where(eq(sampleDataItems.workspaceId, fx.workspaceId));
    }
    expect((await getJobsAtRisk()).map((job) => job.id)).toContain(fx.jobAssignedEmpty);
    expect((await getInbox()).items.map((item) => item.id)).toContain(request!.id);
    await db.delete(jobApprovalRequests).where(eq(jobApprovalRequests.id, request!.id));
  });
});

describe("pctDelta", () => {
  it("compares with the previous period only when it has enough to compare with", () => {
    expect(pctDelta(22, 2)).toBeNull();
    expect(pctDelta(3, 0)).toBeNull();
    expect(pctDelta(10, 5)).toBe(100);
    expect(pctDelta(4, 8)).toBe(-50);
  });
});
