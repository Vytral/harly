import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { db, interviewFeedbackRequests, interviewParticipants } from "@harly/db";

import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));

import { closeInterview, createInterview, updateInterview } from "./lifecycle";
import { replaceInterviewParticipants } from "./participants";
import { createInterviewFixture, type InterviewFixture } from "./test-fixture";

describe.skipIf(!runPipelineIntegration)("observers when an interview is edited (database)", () => {
  let fx: InterviewFixture;
  let lead: string;
  let panel: string;
  let observer: string;

  const ctx = () => ({ workspaceId: fx.workspaceId, actorUserId: fx.userId, via: "dashboard" as const });
  const at = new Date(Date.now() + 5 * 86_400_000);
  const make = async (interviewerId: string, scheduledAt: Date, application?: { applicationId: string; candidateId: string }) =>
    (
      await createInterview(
        ctx(),
        {
          ...(application ?? (await fx.addApplication({ stageId: fx.stages.interview!.id }))),
          interviewerId,
          type: "screening",
          mode: "video",
          scheduledAt,
          durationMins: 60,
        },
        { notifyCandidate: false },
      )
    ).interview;
  const roles = async (interviewId: string) =>
    Object.fromEntries(
      (
        await db
          .select({ userId: interviewParticipants.userId, role: interviewParticipants.role })
          .from(interviewParticipants)
          .where(eq(interviewParticipants.interviewId, interviewId))
      ).map((row) => [row.userId, row.role]),
    );
  async function withObserver() {
    const interview = await make(lead, at);
    await db.transaction((tx) =>
      replaceInterviewParticipants(tx, {
        workspaceId: fx.workspaceId,
        interviewId: interview.id,
        leadId: lead,
        panelIds: [],
        observerIds: [observer],
      }),
    );
    return interview;
  }

  beforeEach(async () => {
    fx = await createInterviewFixture();
    lead = await fx.addMember();
    panel = await fx.addMember();
    observer = await fx.addMember();
  });
  afterEach(async () => {
    await fx.cleanup();
  });

  it("keeps them observers when people are added, sending the whole list", async () => {
    const interview = await withObserver();
    await updateInterview(ctx(), interview.id, { panelIds: [observer, panel] }, { notifyCandidate: false });
    expect(await roles(interview.id)).toEqual({ [lead]: "lead", [panel]: "interviewer", [observer]: "observer" });
  });

  it("does not check them for conflicts, nor ask them for feedback", async () => {
    const interview = await withObserver();
    const later = new Date(at.getTime() + 86_400_000);
    // The observer is busy then; the interview may still move there.
    await make(observer, later);

    await updateInterview(ctx(), interview.id, { scheduledAt: later }, { notifyCandidate: false });
    expect((await roles(interview.id))[observer]).toBe("observer");

    await closeInterview(ctx(), interview.id, "completed");
    const asked = await db
      .select({ userId: interviewFeedbackRequests.userId })
      .from(interviewFeedbackRequests)
      .where(and(eq(interviewFeedbackRequests.interviewId, interview.id)));
    expect(asked.map((row) => row.userId)).toEqual([lead]);
  });

  it("removes one left out of the list, and makes one chosen to lead the lead", async () => {
    const interview = await withObserver();
    await updateInterview(ctx(), interview.id, { interviewerId: observer, panelIds: [lead] }, { notifyCandidate: false });
    expect(await roles(interview.id)).toEqual({ [observer]: "lead", [lead]: "interviewer" });
    await updateInterview(ctx(), interview.id, { panelIds: [] }, { notifyCandidate: false });
    expect(await roles(interview.id)).toEqual({ [observer]: "lead" });
  });
});
