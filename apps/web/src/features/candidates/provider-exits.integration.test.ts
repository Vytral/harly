import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  auditLogs,
  candidateDeletionJobs,
  candidates,
  db,
  integrationHealth,
  interviews,
  member,
  workspaceSettings,
} from "@harly/db";

import { connectCalendars, fakeCalendars } from "@/test-support/fake-calendars";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

const session = vi.hoisted(() => ({ workspaceId: "", userId: "", mayDelete: true }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: async () => ({
    organization: { id: session.workspaceId },
    user: { id: session.userId, email: "admin@example.test" },
    role: "owner",
    roleKey: "owner",
  }),
  getWorkspaceContextOrNull: async () => null,
}));
vi.mock("@/features/workspaces/permissions-server", async (importOriginal) => {
  const guard = async () => {
    if (!session.mayDelete) throw new Error("forbidden");
  };
  return {
    ...(await importOriginal<typeof import("@/features/workspaces/permissions-server")>()),
    requirePermission: vi.fn(guard),
    requireCandidatePermission: vi.fn(guard),
  };
});

import { deleteMeeting } from "@/lib/zoom/client";

import { confirmRemovedByHandAction, permanentlyDeleteCandidateAction } from "./actions";
import { enqueueCandidateDeletionJob, forgetCandidateDeletion, unfinishedDeletions } from "./deletion-jobs";
import { confirmRemovedByHand, remainingExternalItems } from "./external-events";

const PROVIDERS = ["google_calendar", "outlook_calendar", "teams", "zoom", "cal"] as const;

describe.skipIf(!runPipelineIntegration)("deleting a candidate whose meetings are elsewhere (database)", () => {
  const fake = fakeCalendars();
  let fx: PipelineFixture;

  beforeEach(async () => {
    fake.install();
    fake.reset();
    fx = await createPipelineFixture();
    session.workspaceId = fx.workspaceId;
    session.userId = fx.userId;
    session.mayDelete = true;
    await db.insert(member).values({
      id: `member-${fx.workspaceId}`,
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "owner",
      createdAt: new Date(),
    });
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  const column = {
    google_calendar: { gcalEventId: "harlgone" },
    outlook_calendar: { outlookEventId: "AAMk-old" },
    teams: { teamsMeetingId: "teams-1" },
    zoom: { zoomMeetingId: "71" },
    cal: { calBookingUid: "uid-1" },
  } as const;

  async function person(providers: readonly (typeof PROVIDERS)[number][]) {
    const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.interview!.id });
    const ids: string[] = [];
    for (const provider of providers) {
      const [row] = await db
        .insert(interviews)
        .values({
          workspaceId: fx.workspaceId,
          applicationId,
          candidateId,
          jobId: fx.jobId,
          status: "completed",
          scheduledAt: new Date("2031-04-01T10:00:00.000Z"),
          ...column[provider],
        })
        .returning();
      ids.push(row!.id);
    }
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, candidateId));
    return { candidateId, ids };
  }
  const there = async (id: string) => (await db.select().from(candidates).where(eq(candidates.id, id))).length;
  const items = async (candidateId: string) => remainingExternalItems(fx.workspaceId, candidateId);
  const audit = () =>
    db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.workspaceId, fx.workspaceId), eq(auditLogs.action, "candidate.external_removal_confirmed")));
  const connectAll = () =>
    db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId })
      .onConflictDoNothing()
      .then(() =>
        db
          .update(workspaceSettings)
          .set({
            gcalRefreshTokenCiphertext: "x",
            outlookRefreshTokenCiphertext: "x",
            zoomTokenCiphertext: "x",
            calEnabled: true,
            calApiKeyCiphertext: "x",
          })
          .where(eq(workspaceSettings.organizationId, fx.workspaceId)),
      );

  it("lists what remains, and lets nobody confirm while the service is connected", async () => {
    const { candidateId } = await person(PROVIDERS);
    await connectAll();
    const remaining = await items(candidateId);
    expect(remaining.map((item) => item.provider).sort()).toEqual([...PROVIDERS].sort());
    expect(remaining.every((item) => item.connected)).toBe(true);
    for (const item of remaining) {
      expect(await confirmRemovedByHandAction(candidateId, [item])).toEqual({ success: false, error: "removalConnected" });
    }
    expect(await audit()).toEqual([]);
    expect(await items(candidateId)).toHaveLength(5);
    expect(JSON.stringify(remaining)).not.toContain("AAMk-old");
  });

  it("after a disconnection, records who confirmed what, then deletes", async () => {
    const { candidateId } = await person(PROVIDERS);
    expect((await permanentlyDeleteCandidateAction(candidateId)).success).toBe(false);
    expect(await there(candidateId)).toBe(1);
    const remaining = await items(candidateId);
    expect(remaining.every((item) => !item.connected)).toBe(true);
    expect(await confirmRemovedByHandAction(candidateId, remaining)).toEqual({ success: true });
    const logs = await audit();
    expect(logs).toHaveLength(5);
    expect(logs[0]).toMatchObject({ actorId: fx.userId, actorEmail: "admin@example.test", resourceId: candidateId });
    expect(logs.map((log) => (log.metadata as { provider: string }).provider).sort()).toEqual([...PROVIDERS].sort());
    expect(await items(candidateId)).toEqual([]);
    expect(await permanentlyDeleteCandidateAction(candidateId)).toEqual({ success: true });
    expect(await there(candidateId)).toBe(0);
  });

  it("asks nothing of a deletion nobody may make, or of another workspace", async () => {
    const { candidateId, ids } = await person(["zoom"]);
    const asked = [{ interviewId: ids[0]!, provider: "zoom" as const }];
    session.mayDelete = false;
    await expect(confirmRemovedByHandAction(candidateId, asked)).rejects.toThrow("forbidden");
    const other = await createPipelineFixture();
    try {
      expect(
        await confirmRemovedByHand({
          workspaceId: other.workspaceId,
          candidateId,
          actor: { id: other.userId, email: "other@example.test" },
          items: asked,
        }),
      ).toBe("not_found");
    } finally {
      await other.cleanup();
    }
    expect(await items(candidateId)).toHaveLength(1);
  });

  it("refuses a candidate who is not in the trash", async () => {
    const { candidateId, ids } = await person(["zoom"]);
    await db.update(candidates).set({ deletedAt: null }).where(eq(candidates.id, candidateId));
    expect(await confirmRemovedByHandAction(candidateId, [{ interviewId: ids[0]!, provider: "zoom" }])).toEqual({
      success: false,
      error: "removalNotFound",
    });
    expect(await audit()).toEqual([]);
  });

  it("is not held for ever by an Outlook create nobody confirmed", async () => {
    await connectCalendars(fx.workspaceId, { outlook: true, writeOutlook: true });
    const { candidateId, ids } = await person(["zoom"]);
    await db
      .update(interviews)
      .set({ zoomMeetingId: null, status: "scheduled" })
      .where(eq(interviews.id, ids[0]!));
    await db
      .update(workspaceSettings)
      .set({ outlookEnabled: false, outlookRefreshTokenCiphertext: null, outlookAccessTokenCiphertext: null })
      .where(eq(workspaceSettings.organizationId, fx.workspaceId));
    const remaining = await items(candidateId);
    expect(remaining).toMatchObject([{ provider: "outlook_calendar", connected: false }]);
    expect(await confirmRemovedByHandAction(candidateId, remaining)).toEqual({ success: true });
    expect(await permanentlyDeleteCandidateAction(candidateId)).toEqual({ success: true });
  });

  it("says Harly keeps trying, then that it stopped, and a new request starts over", async () => {
    const { candidateId } = await person(["zoom"]);
    expect(await permanentlyDeleteCandidateAction(candidateId)).toEqual({
      success: false,
      error: "cancelZoomFailed deletionKeepsTrying",
    });
    expect((await unfinishedDeletions(fx.workspaceId, [candidateId])).get(candidateId)).toEqual({
      state: "retrying",
      reason: "cancelZoomFailed",
    });
    await db.update(candidateDeletionJobs).set({ attempts: 7 }).where(eq(candidateDeletionJobs.candidateId, candidateId));
    expect((await permanentlyDeleteCandidateAction(candidateId)).error).toBe("cancelZoomFailed deletionStopped");
    expect((await unfinishedDeletions(fx.workspaceId, [candidateId])).get(candidateId)!.state).toBe("stopped");
    expect((await permanentlyDeleteCandidateAction(candidateId)).error).toBe("cancelZoomFailed deletionKeepsTrying");
  });

  it("forgets the old attempt of a restored person, never a privacy request", async () => {
    const { candidateId } = await person([]);
    await enqueueCandidateDeletionJob({ workspaceId: fx.workspaceId, candidateId, requestedBy: "a" });
    await enqueueCandidateDeletionJob({
      workspaceId: fx.workspaceId,
      candidateId: (await person([])).candidateId,
      requestedBy: "a",
      requestId: crypto.randomUUID(),
      requestType: "dsar_erasure",
    });
    await forgetCandidateDeletion(fx.workspaceId, candidateId);
    const jobs = await db.select().from(candidateDeletionJobs).where(eq(candidateDeletionJobs.workspaceId, fx.workspaceId));
    expect(jobs.map((job) => job.requestType)).toEqual(["dsar_erasure"]);
  });

  it("does not count a meeting that is gone against the Zoom connection", async () => {
    vi.spyOn(await import("@/lib/zoom/config"), "getZoomTokenState").mockResolvedValue({ status: "ready", token: "t" });
    const health = () => db.select().from(integrationHealth).where(eq(integrationHealth.workspaceId, fx.workspaceId));
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
    await expect(deleteMeeting(fx.workspaceId, "71")).rejects.toMatchObject({ status: 404 });
    expect(await health()).toEqual([]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    await expect(deleteMeeting(fx.workspaceId, "71")).rejects.toMatchObject({ status: 500 });
    expect(await health()).toHaveLength(1);
  });
});
