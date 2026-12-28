/** The all-feedback notice is written inside the caller's transaction and may not cost it its work. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { db, interviewFeedbackRequests, interviews, notifications, scorecards } from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

import { ensureFeedbackRequests } from "./feedback-requests";

describe.skipIf(!runPipelineIntegration)("feedback requests and the notice about them (database)", () => {
  let fx: InterviewFixture;
  let lead: string;
  let breaker = "";

  beforeAll(async () => {
    fx = await createInterviewFixture();
    lead = await fx.addMember({ role: "interviewer" });
    breaker = `test_notice_fails_${fx.workspaceId.replace(/\W/g, "_")}`;
  });
  afterAll(async () => {
    await db.execute(sql.raw(`drop function if exists ${breaker}() cascade`));
    await fx?.cleanup();
  });

  /** An ended interview whose only interviewer already answered, so creating the request announces. */
  async function answeredInterview() {
    const [interview] = await db
      .insert(interviews)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: fx.applicationId,
        candidateId: fx.candidateId,
        jobId: fx.jobId,
        interviewerId: lead,
        scheduledAt: new Date(Date.now() - 86_400_000),
        status: "completed",
      })
      .returning();
    await db.insert(scorecards).values({
      workspaceId: fx.workspaceId,
      candidateId: fx.candidateId,
      applicationId: fx.applicationId,
      interviewId: interview!.id,
      authorId: lead,
      rating: "strong",
    });
    return interview!;
  }

  const complete = (interview: typeof interviews.$inferSelect) =>
    db.transaction((tx) => ensureFeedbackRequests(tx, { workspaceId: fx.workspaceId, interview }));
  const requests = (interviewId: string) =>
    db.$count(interviewFeedbackRequests, eq(interviewFeedbackRequests.interviewId, interviewId));
  const notices = (interviewId: string) =>
    db.$count(
      notifications,
      and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.dedupeKey, `feedback-all:${interviewId}:1`)),
    );

  it("announces from within the caller's transaction", async () => {
    const interview = await answeredInterview();
    await complete(interview);
    expect(await requests(interview.id)).toBe(1);
    expect(await notices(interview.id)).toBeGreaterThan(0);
  });

  it("keeps the requests when a statement of the notice fails", async () => {
    await db.execute(
      sql.raw(`create function ${breaker}() returns trigger language plpgsql as $$ begin raise exception 'synthetic failure'; end $$`),
    );
    await db.execute(
      sql.raw(`create trigger ${breaker} before insert on notifications for each row
        when (new.workspace_id = '${fx.workspaceId}') execute function ${breaker}()`),
    );
    const interview = await answeredInterview();
    await expect(complete(interview)).resolves.toBe(1);
    expect(await requests(interview.id)).toBe(1);
    expect(await notices(interview.id)).toBe(0);
  });
});
