/** Link limits, shared interview types, blind counts and queued names (database). */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  aiEvaluations,
  candidates,
  customRoles,
  db,
  emailOutbox,
  interviewFeedbackRequests,
  interviewInvitations,
  interviewTemplates,
  jobs,
  workspaceSettings,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const session = vi.hoisted(() => ({ context: {} as Record<string, unknown>, limits: [] as string[] }));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: async () => session.context,
  getWorkspaceContextOrNull: async () => session.context,
}));
vi.mock("@/lib/portal-rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/portal-rate-limit")>()),
  currentOriginHash: async () => "origin",
  passesPortalRateLimit: async (key: string) => {
    session.limits.push(key);
    return true;
  },
}));

import { enqueueTeamEmail } from "@/features/comms/enqueue-team-email";
import { getPipelineSummary } from "@/features/pipeline/data";

import { loadPublicInvitation, sendNoTimesNote } from "./public";
import { archiveTemplate, saveTemplate } from "./templates";
import { invitationToken } from "./token";

describe.skipIf(!runPipelineIntegration)("second review findings (database)", () => {
  let fx: InterviewFixture;

  beforeAll(async () => {
    fx = await createInterviewFixture();
    session.context = {
      organization: { id: fx.workspaceId },
      user: { id: fx.userId, email: "fixture@example.test" },
      session: { id: "s" },
      role: "owner",
      roleKey: "owner",
    };
  });
  afterAll(async () => {
    await fx.cleanup();
  });

  it("counts a link's own limit only for a request signed for it", async () => {
    const [invitation] = await db
      .insert(interviewInvitations)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: fx.applicationId,
        candidateId: fx.candidateId,
        jobId: fx.jobId,
        rules: {} as never,
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      .returning();
    const good = invitationToken(invitation!.id, 1);
    const forged = `${good.slice(0, -4)}${good.endsWith("AAAA") ? "BBBB" : "AAAA"}`;
    const own = () => session.limits.filter((key) => key.endsWith(invitation!.id));
    session.limits.length = 0;
    await loadPublicInvitation(forged);
    await sendNoTimesNote(forged, "x");
    expect(own()).toEqual([]);
    expect(session.limits).toEqual(["schedule-read:origin", "schedule-write:origin"]);
    await loadPublicInvitation(good);
    expect(own()).toEqual([`schedule-read:${invitation!.id}`]);
  });

  it("keeps a shared interview type from a manager who does not have every job that offers it", async () => {
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: "assigned-recruiter",
      name: "Assigned recruiter",
      permissions: ["interviews:manage", "jobs:edit", "candidates:view", "jobs:view"],
      scope: { jobAccess: "assigned" },
    });
    const limited = { workspaceId: fx.workspaceId, actorUserId: await fx.addMember({ role: "assigned-recruiter" }) };
    const rules = { v: 1, type: "technical", mode: "video", durationMins: 30, groups: [{ mode: "all", userIds: [fx.userId] }] };
    const [shared, unused] = await db
      .insert(interviewTemplates)
      .values(["Shared", "Unused"].map((name) => ({ workspaceId: fx.workspaceId, name, rules: rules as never })))
      .returning();
    await db.update(jobs).set({ interviewTemplateId: shared!.id }).where(eq(jobs.id, fx.jobId));
    await expect(archiveTemplate(limited, shared!.id)).rejects.toMatchObject({ code: "type_in_use" });
    await expect(saveTemplate(limited, { id: shared!.id, name: "Mine", rules })).rejects.toMatchObject({ code: "type_in_use" });
    await archiveTemplate(limited, unused!.id);
    await archiveTemplate({ workspaceId: fx.workspaceId, actorUserId: fx.userId }, shared!.id);
  });

  it("does not count a recommendation its reader may not see yet", async () => {
    await db.insert(aiEvaluations).values({
      workspaceId: fx.workspaceId,
      candidateId: fx.candidateId,
      applicationId: fx.applicationId,
      jobId: fx.jobId,
      provider: "rules",
      modelId: "rules-v2",
      recommendation: "no",
      summary: "s",
    });
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, blindFeedbackEnabled: true, blindFeedbackStrict: true })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { blindFeedbackStrict: true, blindFeedbackEnabled: true } });
    expect((await getPipelineSummary(fx.jobId))!.byRecommendation.no).toBe(1);
    await db.insert(interviewFeedbackRequests).values({
      workspaceId: fx.workspaceId,
      applicationId: fx.applicationId,
      userId: fx.userId,
      requestedById: fx.userId,
      dueAt: new Date(),
    });
    expect((await getPipelineSummary(fx.jobId))!.byRecommendation.no).toBe(0);
  });

  it("queues the recruiter's email without the candidate's name or address when names are hidden", async () => {
    await db.update(candidates).set({ firstName: "Zelda", lastName: "Quill", email: "zq@example.test" }).where(eq(candidates.id, fx.candidateId));
    await db
      .update(workspaceSettings)
      .set({ aiResumeAnonymization: true })
      .where(eq(workspaceSettings.organizationId, fx.workspaceId));
    await enqueueTeamEmail({
      workspaceId: fx.workspaceId,
      userId: fx.userId,
      mode: "now",
      kind: "application.received.recruiter",
      about: { type: "application.created", applicationId: fx.applicationId, candidateId: fx.candidateId },
      payload: {
        ownerEmail: "owner@example.test",
        candidateName: "Zelda Quill",
        candidateEmail: "zq@example.test",
        candidateId: fx.candidateId,
        notes: "Ask Quill",
      },
      dedupeKey: `review-findings:${fx.applicationId}`,
    });
    const rows = await db.select().from(emailOutbox).where(eq(emailOutbox.workspaceId, fx.workspaceId));
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows.map((row) => row.payload))).not.toMatch(/Zelda|Quill|zq@/);
  });
});
