import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, like } from "drizzle-orm";

import {
  db,
  interviewFeedbackRequests,
  interviews,
  jobHiringTeam,
  scorecards,
  workspaceSettings,
  notifications,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { replaceInterviewParticipants } from "@/features/interviews/participants";
import { indexMyScorecards, isPendingMyReview } from "@/features/review/rules";
import { PERMISSIONS, type Permission } from "@/features/workspaces/permissions";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

import { createScorecardForApi } from "./service";
import { scorecardVisibilitySql } from "./visibility";

describe.skipIf(!runPipelineIntegration)("interview feedback (database)", () => {
  let fx: InterviewFixture;
  let lead: string;
  let panelist: string;
  let stranger: string;
  let viewer: string;
  let recruiterOnTeam: string;
  let firstInterview: string;
  let secondInterview: string;

  async function interview(over: Partial<typeof interviews.$inferInsert> = {}) {
    const [row] = await db
      .insert(interviews)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: fx.applicationId,
        candidateId: fx.candidateId,
        jobId: fx.jobId,
        interviewerId: lead,
        scheduledAt: new Date(Date.now() - 86_400_000),
        status: "completed",
        ...over,
      })
      .returning({ id: interviews.id });
    await replaceInterviewParticipants(db, {
      workspaceId: fx.workspaceId,
      interviewId: row!.id,
      leadId: lead,
      panelIds: [panelist],
    });
    return row!.id;
  }

  const give = (actorUserId: string, over: Partial<Parameters<typeof createScorecardForApi>[0]["values"]> = {}) =>
    createScorecardForApi({
      workspaceId: fx.workspaceId,
      actorUserId,
      values: { candidateId: fx.candidateId, applicationId: fx.applicationId, rating: "strong", ...over },
    });

  beforeAll(async () => {
    fx = await createInterviewFixture();
    lead = await fx.addMember({ role: "interviewer" });
    panelist = await fx.addMember({ role: "interviewer" });
    stranger = await fx.addMember({ role: "interviewer" });
    viewer = await fx.addMember({ role: "viewer" });
    recruiterOnTeam = await fx.addMember({ role: "coordinator" });
    await db.insert(jobHiringTeam).values({
      workspaceId: fx.workspaceId,
      jobId: fx.jobId,
      userId: recruiterOnTeam,
      role: "recruiter",
    });
    firstInterview = await interview();
    secondInterview = await interview();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  it("keeps one scorecard per interview for the same author instead of overwriting", async () => {
    const first = await give(lead, { interviewId: firstInterview, rating: "strong", comment: "Great systems answer" });
    const second = await give(lead, { interviewId: secondInterview, rating: "weak", comment: "Struggled in the live round" });

    expect(first.id).not.toBe(second.id);
    const stored = await db
      .select({ id: scorecards.id, interviewId: scorecards.interviewId, rating: scorecards.rating })
      .from(scorecards)
      .where(and(eq(scorecards.authorId, lead), eq(scorecards.applicationId, fx.applicationId)));
    expect(stored).toHaveLength(2);
    expect(stored.find((row) => row.interviewId === firstInterview)?.rating).toBe("strong");
  });

  it("resubmitting for the same interview edits that scorecard", async () => {
    const again = await give(lead, { interviewId: firstInterview, rating: "mixed", comment: "On reflection, mixed" });
    const stored = await db
      .select({ rating: scorecards.rating, comment: scorecards.comment })
      .from(scorecards)
      .where(and(eq(scorecards.authorId, lead), eq(scorecards.interviewId, firstInterview)));
    expect(stored).toEqual([{ rating: "mixed", comment: "On reflection, mixed" }]);
    expect(again.interviewId).toBe(firstInterview);
  });

  it("files feedback without a stage under the application's current stage, so the review queue clears", async () => {
    const card = await give(panelist);
    expect(card.stageId).toBe(fx.stages.interview!.id);
    expect(card.stageName).toBe(fx.stages.interview!.name);
    const mine = indexMyScorecards([card]);
    expect(
      isPendingMyReview(
        {
          applicationId: fx.applicationId,
          stageId: fx.stages.interview!.id,
          stageName: fx.stages.interview!.name,
          kind: "screening",
          hasInterview: true,
        },
        mine,
      ),
    ).toBe(false);
  });

  it("marks the author's feedback request as submitted", async () => {
    await db.insert(interviewFeedbackRequests).values({
      workspaceId: fx.workspaceId,
      interviewId: secondInterview,
      userId: panelist,
      dueAt: new Date(),
    });
    const card = await give(panelist, { interviewId: secondInterview });
    const [request] = await db
      .select({ status: interviewFeedbackRequests.status, scorecardId: interviewFeedbackRequests.scorecardId })
      .from(interviewFeedbackRequests)
      .where(
        and(
          eq(interviewFeedbackRequests.interviewId, secondInterview),
          eq(interviewFeedbackRequests.userId, panelist),
        ),
      );
    expect(request).toEqual({ status: "submitted", scorecardId: card.id });
  });

  it("says once that all feedback is in, and names nobody when names are hidden", async () => {
    const third = await interview();
    await db.insert(interviewFeedbackRequests).values(
      [lead, panelist].map((userId) => ({ workspaceId: fx.workspaceId, interviewId: third, userId, dueAt: new Date() })),
    );
    const told = () =>
      db
        .select({ title: notifications.title, metadata: notifications.metadata, key: notifications.dedupeKey })
        .from(notifications)
        .where(and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.type, "feedback_all_submitted"), like(notifications.dedupeKey, `feedback-all:${third}%`)));
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, aiResumeAnonymization: true })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { aiResumeAnonymization: true } });
    try {
      await give(lead, { interviewId: third });
      expect(await told()).toEqual([]);
      await give(panelist, { interviewId: third });
      const first = await told();
      expect(first.length).toBeGreaterThan(0);
      expect(first[0]!.metadata).toMatchObject({ copy: { key: "feedbackAllSubmittedHidden" } });
      expect(JSON.stringify(first)).not.toContain("candidateName");
      // Editing afterwards is not news.
      await give(panelist, { interviewId: third, rating: "mixed" });
      expect(await told()).toHaveLength(first.length);
    } finally {
      await db.update(workspaceSettings).set({ aiResumeAnonymization: false }).where(eq(workspaceSettings.organizationId, fx.workspaceId));
    }
  });

  it("refuses an interview that belongs to another application or candidate", async () => {
    const other = await fx.addApplication({ stageId: fx.stages.interview!.id });
    await expect(
      give(lead, { interviewId: firstInterview, applicationId: other.applicationId, candidateId: other.candidateId }),
    ).rejects.toThrow(/does not belong|not found/i);
  });

  describe("who may give feedback", () => {
    it("an interviewer who is not on this interview or the job's team may not", async () => {
      await expect(give(stranger)).rejects.toThrow(/interviewers and the hiring team/i);
    });

    it("a member of the job's hiring team may, with the permission", async () => {
      await expect(give(recruiterOnTeam)).resolves.toMatchObject({ authorId: recruiterOnTeam });
    });

    it("someone without interviews:feedback may not, even on the interview", async () => {
      await db.insert(interviews).values({
        workspaceId: fx.workspaceId,
        applicationId: fx.applicationId,
        candidateId: fx.candidateId,
        jobId: fx.jobId,
        interviewerId: viewer,
        scheduledAt: new Date(),
      });
      await expect(give(viewer)).rejects.toThrow(/permission/i);
    });

    it("the workspace owner may: they can manage the hiring team anyway", async () => {
      await expect(give(fx.userId)).resolves.toMatchObject({ authorId: fx.userId });
    });

    it("a suspended member may not", async () => {
      const suspended = await fx.addMember({ role: "interviewer", status: "suspended" });
      await expect(give(suspended)).rejects.toThrow(/actor is required/i);
    });
  });

  describe("blind feedback", () => {
    const all: readonly Permission[] = PERMISSIONS;
    const visibleTo = async (userId: string, permissions: readonly Permission[]) => {
      const predicate = await scorecardVisibilitySql({ workspaceId: fx.workspaceId, userId, permissions });
      const rows = await db
        .select({ authorId: scorecards.authorId })
        .from(scorecards)
        .where(and(eq(scorecards.applicationId, fx.applicationId), predicate));
      return rows.map((row) => row.authorId);
    };

    it("hides other people's scorecards from someone who has not submitted theirs", async () => {
      await db.delete(scorecards).where(eq(scorecards.authorId, fx.userId));
      const third = await fx.addMember({ role: "interviewer" });
      expect(await visibleTo(third, ["interviews:feedback"])).toEqual([]);
    });

    it("shows everything once they submitted, and always their own", async () => {
      const seen = await visibleTo(lead, ["interviews:feedback"]);
      expect(new Set(seen)).toEqual(new Set([lead, panelist, recruiterOnTeam]));
    });

    it("lets decision makers (roles that edit jobs) see everything", async () => {
      const third = await fx.addMember({ role: "interviewer" });
      expect((await visibleTo(third, ["interviews:feedback", "jobs:edit"])).length).toBeGreaterThan(2);
      expect((await visibleTo(third, all)).length).toBeGreaterThan(2);
    });

    it("can be switched off for the workspace", async () => {
      await db
        .insert(workspaceSettings)
        .values({ organizationId: fx.workspaceId, blindFeedbackEnabled: false })
        .onConflictDoUpdate({
          target: workspaceSettings.organizationId,
          set: { blindFeedbackEnabled: false },
        });
      const third = await fx.addMember({ role: "interviewer" });
      expect((await visibleTo(third, ["interviews:feedback"])).length).toBeGreaterThan(2);
    });
  });

  describe("interview feedback gate", () => {
    const refusal = (promise: Promise<unknown>) => promise.catch((error: unknown) => error);

    it("refuses feedback before a scheduled interview has ended", async () => {
      const upcoming = await interview({
        status: "scheduled",
        scheduledAt: new Date(Date.now() + 86_400_000),
        durationMins: 45,
      });
      // Started ten minutes ago and still running.
      const running = await interview({
        status: "scheduled",
        scheduledAt: new Date(Date.now() - 10 * 60_000),
        durationMins: 60,
      });
      for (const interviewId of [upcoming, running]) {
        expect(await refusal(give(lead, { interviewId }))).toMatchObject({
          code: "conflict",
          details: { code: "interview_not_ended" },
        });
      }
      const stored = await db
        .select({ id: scorecards.id })
        .from(scorecards)
        .where(eq(scorecards.interviewId, upcoming));
      expect(stored).toEqual([]);
    });

    it("accepts feedback once a scheduled interview's end time has passed", async () => {
      const ended = await interview({
        status: "scheduled",
        scheduledAt: new Date(Date.now() - 2 * 3_600_000),
        durationMins: 60,
      });
      const card = await give(lead, { interviewId: ended });
      expect(card.interviewId).toBe(ended);
    });

    it("refuses feedback for a canceled interview or a no-show", async () => {
      for (const status of ["canceled", "no_show"] as const) {
        const closed = await interview({ status });
        expect(await refusal(give(lead, { interviewId: closed }))).toMatchObject({
          details: { code: "interview_not_held" },
        });
      }
    });

    it("keeps stage-level feedback available without an interview", async () => {
      const card = await give(recruiterOnTeam, { rating: "mixed" });
      expect(card.interviewId).toBeNull();
    });
  });
});
