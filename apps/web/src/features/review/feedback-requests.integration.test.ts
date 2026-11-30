import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import {
  activityEvents,
  customRoles,
  db,
  interviewFeedbackRequests,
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

import { createScorecardForApi } from "@/features/scorecards/service";
import type { WorkspaceSearchActor } from "@/features/search/scope";
import { listOverdueFeedbackRequests } from "@/features/interviews/feedback-requests";

import {
  cancelFeedbackRequest,
  listFeedbackReviewerOptions,
  requestApplicationFeedback,
} from "./feedback-requests";
import { getReviewQueue } from "./queue";

const FEEDBACK = ["candidates:view", "interviews:feedback", "jobs:view"] as const;

describe.skipIf(!runPipelineIntegration)("request feedback (database)", () => {
  let fx: PipelineFixture;
  let requester: string;
  let reviewer: string;
  let teammate: string;
  let noFeedbackRole: string;
  let scopedOut: string;
  const users: string[] = [];

  function actorOf(userId: string): WorkspaceSearchActor {
    return {
      workspaceId: fx.workspaceId,
      userId,
      permissions: [...FEEDBACK],
      scope: { jobAccess: "all", departments: [], regions: [] },
    };
  }

  beforeAll(async () => {
    fx = await createPipelineFixture();
    const tag = randomUUID().slice(0, 6);
    await db.insert(customRoles).values([
      {
        workspaceId: fx.workspaceId,
        key: `collab-${tag}`,
        name: "Collaborator",
        permissions: ["candidates:view", "collab:write", "interviews:feedback", "jobs:view"],
        scope: { jobAccess: "all", departments: [], regions: [] },
      },
      {
        workspaceId: fx.workspaceId,
        key: `nofb-${tag}`,
        name: "No feedback",
        permissions: ["candidates:view", "jobs:view"],
        scope: { jobAccess: "all", departments: [], regions: [] },
      },
      {
        workspaceId: fx.workspaceId,
        key: `assigned-${tag}`,
        name: "Assigned only",
        permissions: ["candidates:view", "interviews:feedback", "jobs:view"],
        scope: { jobAccess: "assigned", departments: [], regions: [] },
      },
    ]);
    requester = await addMember(fx.workspaceId, `collab-${tag}`, "requester");
    reviewer = await addMember(fx.workspaceId, `collab-${tag}`, "reviewer");
    teammate = await addMember(fx.workspaceId, `collab-${tag}`, "teammate");
    noFeedbackRole = await addMember(fx.workspaceId, `nofb-${tag}`, "nofb");
    scopedOut = await addMember(fx.workspaceId, `assigned-${tag}`, "scopedout");
    users.push(requester, reviewer, teammate, noFeedbackRole, scopedOut);
  });

  afterAll(async () => {
    await fx?.cleanup();
    await removeUsers(users);
  });

  it("offers only teammates who can see the job and give feedback", async () => {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const options = await listFeedbackReviewerOptions({
      workspaceId: fx.workspaceId,
      actorUserId: requester,
      applicationId,
    });
    const ids = options.map((entry) => entry.userId);
    expect(ids).toContain(reviewer);
    expect(ids).toContain(teammate);
    expect(ids).not.toContain(requester);
    expect(ids).not.toContain(noFeedbackRole);
    expect(ids).not.toContain(scopedOut);
  });

  it("creates the request, notifies the reviewer, queues it, and a scorecard fulfils it", async () => {
    const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const dueAt = new Date(Date.now() + 3 * 86_400_000);
    await requestApplicationFeedback({
      workspaceId: fx.workspaceId,
      actorUserId: requester,
      applicationId,
      reviewerIds: [reviewer],
      note: "Is the Go experience real?",
      dueAt,
    });

    const [request] = await db
      .select()
      .from(interviewFeedbackRequests)
      .where(and(eq(interviewFeedbackRequests.applicationId, applicationId), eq(interviewFeedbackRequests.userId, reviewer)));
    expect(request).toMatchObject({ interviewId: null, status: "pending", requestedById: requester, note: "Is the Go experience real?" });
    expect(request?.dueAt.getTime()).toBe(dueAt.getTime());

    const notes = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, reviewer), eq(notifications.type, "feedback.requested")));
    expect(notes).toHaveLength(1);
    expect(notes[0]?.href).toContain(applicationId);
    const [event] = await db
      .select()
      .from(activityEvents)
      .where(and(eq(activityEvents.entityId, applicationId), eq(activityEvents.type, "feedback.requested")));
    expect(event?.actorId).toBe(requester);

    // It shows in the reviewer's review queue, outside a review stage too.
    const queue = await getReviewQueue(actorOf(reviewer));
    const item = queue.items.find((entry) => entry.applicationId === applicationId);
    expect(item?.action).toBe("requestedFeedback");
    expect(item?.candidateId).toBe(candidateId);
    // Not in anyone else's queue.
    expect((await getReviewQueue(actorOf(teammate))).items.some((entry) => entry.applicationId === applicationId)).toBe(false);

    // The reviewer is not on the hiring team, but may answer the request.
    const scorecard = await createScorecardForApi({
      workspaceId: fx.workspaceId,
      actorUserId: reviewer,
      values: { candidateId, applicationId, rating: "strong", comment: "Solid.", criteria: [] },
    });
    const [after] = await db
      .select()
      .from(interviewFeedbackRequests)
      .where(eq(interviewFeedbackRequests.id, request!.id));
    expect(after).toMatchObject({ status: "submitted", scorecardId: scorecard.id });
    expect((await getReviewQueue(actorOf(reviewer))).items.some((entry) => entry.applicationId === applicationId)).toBe(false);
  });

  it("refuses a reviewer who cannot give feedback, someone asking themselves, and a past due date", async () => {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const base = { workspaceId: fx.workspaceId, actorUserId: requester, applicationId };
    await expect(requestApplicationFeedback({ ...base, reviewerIds: [noFeedbackRole] })).rejects.toThrow(/permission to give feedback/);
    await expect(requestApplicationFeedback({ ...base, reviewerIds: [scopedOut] })).rejects.toThrow(/access to this job/);
    await expect(requestApplicationFeedback({ ...base, reviewerIds: [requester] })).rejects.toThrow(/yourself/);
    await expect(requestApplicationFeedback({ ...base, reviewerIds: [] })).rejects.toThrow(/at least one/);
    await expect(
      requestApplicationFeedback({ ...base, reviewerIds: [reviewer], dueAt: new Date(Date.now() - 1000) }),
    ).rejects.toThrow(/future/);
    // A member without collab:write cannot ask at all.
    await expect(
      requestApplicationFeedback({ ...base, actorUserId: noFeedbackRole, reviewerIds: [reviewer] }),
    ).rejects.toThrow(/not found/i);
  });

  it("refreshes an open request instead of duplicating it, and can cancel it", async () => {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const base = { workspaceId: fx.workspaceId, actorUserId: requester, applicationId, reviewerIds: [teammate] };
    await requestApplicationFeedback({ ...base, note: "first" });
    await requestApplicationFeedback({ ...base, note: "second" });
    const rows = await db
      .select()
      .from(interviewFeedbackRequests)
      .where(and(eq(interviewFeedbackRequests.applicationId, applicationId), eq(interviewFeedbackRequests.userId, teammate)));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.note).toBe("second");
    await cancelFeedbackRequest({ workspaceId: fx.workspaceId, actorUserId: requester, requestId: rows[0]!.id });
    const [cancelled] = await db.select().from(interviewFeedbackRequests).where(eq(interviewFeedbackRequests.id, rows[0]!.id));
    expect(cancelled?.status).toBe("waived");
    expect((await getReviewQueue(actorOf(teammate))).items.some((entry) => entry.applicationId === applicationId)).toBe(false);
  });

  it("is chased by the reminder cron once overdue", async () => {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    await requestApplicationFeedback({
      workspaceId: fx.workspaceId,
      actorUserId: requester,
      applicationId,
      reviewerIds: [reviewer],
    });
    const future = new Date(Date.now() + 10 * 86_400_000);
    const overdue = await listOverdueFeedbackRequests(future, 500);
    const mine = overdue.find((entry) => entry.applicationId === applicationId && entry.userId === reviewer);
    expect(mine).toBeDefined();
    expect(mine?.interviewId).toBeNull();
  });

  it("lets a hiring-team member's request still work through the existing interview path", async () => {
    // Regression guard: interview requests still carry an interview and are not mixed up.
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    await db.insert(jobHiringTeam).values({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId: teammate, role: "interviewer" }).onConflictDoNothing();
    await requestApplicationFeedback({
      workspaceId: fx.workspaceId,
      actorUserId: requester,
      applicationId,
      reviewerIds: [teammate],
    });
    const rows = await db
      .select()
      .from(interviewFeedbackRequests)
      .where(eq(interviewFeedbackRequests.applicationId, applicationId));
    expect(rows.every((row) => row.interviewId === null)).toBe(true);
  });

  it.each(["rejected", "withdrawn", "hired"] as const)(
    "refuses to request feedback on a %s application and stores nothing",
    async (status) => {
      const stage = status === "withdrawn" ? fx.stages.rejected! : fx.stages[status]!;
      const { applicationId } = await fx.addApplication({ stageId: stage.id, status });
      const error = await requestApplicationFeedback({
        workspaceId: fx.workspaceId,
        actorUserId: requester,
        applicationId,
        reviewerIds: [reviewer],
      }).catch((caught: unknown) => caught);
      expect(error).toMatchObject({ code: "conflict", details: { code: "application_closed" } });
      const rows = await db
        .select({ id: interviewFeedbackRequests.id })
        .from(interviewFeedbackRequests)
        .where(eq(interviewFeedbackRequests.applicationId, applicationId));
      expect(rows).toEqual([]);
    },
  );
});
