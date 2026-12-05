import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { applications, candidates, db, interviewFeedbackRequests, interviews, scorecards } from "@harly/db";

import {
  createAuthorizationFixture,
  type ActorKey,
  type AuthorizationFixture,
} from "@/test-support/authorization-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));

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

import { resolveSearchActor } from "@/features/search/workspace-search";

import { getNeedsScheduling, getReviewQueue } from "./queue";

describe.skipIf(!runPipelineIntegration)("review queue (database)", () => {
  let fx: AuthorizationFixture;
  let interviewCandidate: string;

  async function actor(key: ActorKey) {
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.users[key];
    ctx.roleKey = fx.roleKeys[key];
    // A fresh object per call: the loader is cached per actor instance.
    return resolveSearchActor();
  }

  beforeAll(async () => {
    fx = await createAuthorizationFixture();
    // An application in an interview-kind stage with no interview scheduled.
    const [candidate] = await db
      .insert(candidates)
      .values({
        workspaceId: fx.workspaceId,
        firstName: "Queue",
        lastName: "Interview",
        email: "queue-interview@example.test",
      })
      .returning({ id: candidates.id });
    interviewCandidate = candidate!.id;
    await db.insert(applications).values({
      workspaceId: fx.workspaceId,
      candidateId: interviewCandidate,
      jobId: fx.jobA,
      currentStageId: fx.stagesA.interview!.id,
    });
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  it("returns nothing without candidates:view", async () => {
    const none = await actor("none");
    expect(await getReviewQueue(none)).toEqual({ total: 0, waitingOverWeek: 0, items: [] });
    expect(await getNeedsScheduling(none)).toEqual({ total: 0, items: [] });
  });

  it("lists screening applications inside the caller's scope only", async () => {
    const scoped = await getReviewQueue(await actor("scoped"));
    const ids = scoped.items.map((item) => item.candidateId);
    expect(ids).toContain(fx.candidateA);
    expect(ids).not.toContain(fx.candidateB);
    expect(scoped.total).toBe(scoped.items.length);
    expect(scoped.items.every((item) => item.stageKind === "screening" || item.stageKind === "interview")).toBe(true);

    const full = await getReviewQueue(await actor("full"));
    expect(full.items.map((item) => item.candidateId)).toEqual(
      expect.arrayContaining([fx.candidateA, fx.candidateB]),
    );
  });

  it("keeps an interview-stage application out of the queue until an interview exists", async () => {
    const full = await actor("full");
    const queue = await getReviewQueue(full);
    expect(queue.items.map((item) => item.candidateId)).not.toContain(interviewCandidate);
    const scheduling = await getNeedsScheduling(full);
    expect(scheduling.items.map((item) => item.candidateId)).toContain(interviewCandidate);
  });

  it("applies the limit to items but not to the total", async () => {
    const full = await actor("full");
    const all = await getReviewQueue(full);
    const limited = await getReviewQueue(full, { limit: 1 });
    expect(limited.items).toHaveLength(1);
    expect(limited.total).toBe(all.total);
    expect(limited.items[0]).toEqual(all.items[0]);
  });

  it("drops an application once the caller submitted a scorecard for its current stage", async () => {
    const [app] = await db
      .select({ id: applications.id })
      .from(applications)
      .where(eq(applications.candidateId, fx.candidateA));
    const before = await getReviewQueue(await actor("full"));
    expect(before.items.map((item) => item.applicationId)).toContain(app!.id);

    await db.insert(scorecards).values({
      workspaceId: fx.workspaceId,
      candidateId: fx.candidateA,
      applicationId: app!.id,
      stageId: fx.stagesA.screening!.id,
      stageName: fx.stagesA.screening!.name,
      authorId: fx.users.full,
      rating: "strong",
    });
    const after = await getReviewQueue(await actor("full"));
    expect(after.items.map((item) => item.applicationId)).not.toContain(app!.id);
    // Someone else's scorecard does not clear it for them.
    const other = await getReviewQueue(await actor("scoped"));
    expect(other.items.map((item) => item.applicationId)).toContain(app!.id);
  });

  describe("interview feedback", () => {
    let interviewId: string;
    let applicationId: string;

    beforeAll(async () => {
      const [app] = await db
        .select({ id: applications.id })
        .from(applications)
        .where(eq(applications.candidateId, interviewCandidate));
      applicationId = app!.id;
      const [row] = await db
        .insert(interviews)
        .values({
          workspaceId: fx.workspaceId,
          applicationId,
          candidateId: interviewCandidate,
          jobId: fx.jobA,
          interviewerId: fx.users.full,
          scheduledAt: new Date(Date.now() - 3 * 86_400_000),
          status: "completed",
        })
        .returning({ id: interviews.id });
      interviewId = row!.id;
    });

    it("lists the application only for the interviewer who owes feedback, not for everyone who can see it", async () => {
      await db.insert(interviewFeedbackRequests).values({
        workspaceId: fx.workspaceId,
        interviewId,
        userId: fx.users.full,
        dueAt: new Date(),
      });

      const mine = await getReviewQueue(await actor("full"));
      const item = mine.items.find((entry) => entry.applicationId === applicationId);
      expect(item).toMatchObject({ action: "interviewFeedback", stageKind: "interview" });
      expect(item!.ageDays).toBeGreaterThanOrEqual(2);

      // Same stage, same view access, no interview: not their queue.
      const other = await getReviewQueue(await actor("scoped"));
      expect(other.items.map((entry) => entry.applicationId)).not.toContain(applicationId);
      // It is no longer waiting to be scheduled either.
      const scheduling = await getNeedsScheduling(await actor("full"));
      expect(scheduling.items.map((entry) => entry.applicationId)).not.toContain(applicationId);
    });

    it("clears once the feedback for that interview is submitted", async () => {
      const [scorecard] = await db
        .insert(scorecards)
        .values({
          workspaceId: fx.workspaceId,
          candidateId: interviewCandidate,
          applicationId,
          interviewId,
          authorId: fx.users.full,
          rating: "strong",
        })
        .returning({ id: scorecards.id });
      await db
        .update(interviewFeedbackRequests)
        .set({ status: "submitted", scorecardId: scorecard!.id })
        .where(eq(interviewFeedbackRequests.interviewId, interviewId));

      const queue = await getReviewQueue(await actor("full"));
      expect(queue.items.map((entry) => entry.applicationId)).not.toContain(applicationId);
    });

    it("keeps the feedback in the queue after the candidate moved to a later stage", async () => {
      await db
        .update(interviewFeedbackRequests)
        .set({ status: "pending", scorecardId: null })
        .where(eq(interviewFeedbackRequests.interviewId, interviewId));
      await db
        .update(applications)
        .set({ currentStageId: fx.stagesA.offer!.id })
        .where(eq(applications.id, applicationId));

      const queue = await getReviewQueue(await actor("full"));
      expect(queue.items.find((entry) => entry.applicationId === applicationId)).toMatchObject({
        action: "interviewFeedback",
      });
    });
  });
});
