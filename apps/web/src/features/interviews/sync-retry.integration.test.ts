import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { db, interviewSyncs, interviews } from "@harly/db";

import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const m = vi.hoisted(() => ({
  gcalConfig: vi.fn(),
  syncGCal: vi.fn(),
  updateGCal: vi.fn(),
  cancelGCal: vi.fn(),
}));

vi.mock("@/lib/gcal/config", () => ({ getWorkspaceGCalConfig: m.gcalConfig }));
vi.mock("@/lib/gcal/sync", () => ({
  syncInterviewToGCal: m.syncGCal,
  updateInterviewGCalEvent: m.updateGCal,
  cancelInterviewGCalEvent: m.cancelGCal,
  gcalEventIdForInterview: (id: string) => `harl${id}`,
}));
vi.mock("@/lib/zoom/config", () => ({ getZoomToken: vi.fn(async () => null) }));
vi.mock("@/lib/outlook/config", () => ({ getWorkspaceOutlookConfig: vi.fn(async () => null) }));
vi.mock("@/lib/jitsi/config", () => ({ getWorkspaceJitsiConfig: vi.fn(async () => null) }));
vi.mock("@/lib/zoom/sync", () => ({
  syncInterviewToZoom: vi.fn(),
  replaceInterviewToZoom: vi.fn(),
  cancelInterviewZoomMeeting: vi.fn(),
}));
vi.mock("@/lib/outlook/teams-sync", () => ({
  syncInterviewToTeams: vi.fn(),
  replaceInterviewToTeams: vi.fn(),
  cancelInterviewTeamsMeeting: vi.fn(),
}));
vi.mock("@/lib/jitsi/sync", () => ({
  syncInterviewToJitsi: vi.fn(),
  cancelInterviewJitsiMeeting: vi.fn(),
}));
vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});

import {
  abandonProviderSyncs,
  claimDueInterviewSyncs,
  trackInterviewSync,
} from "@/lib/interviews/sync-ledger";

import { retryInterviewSyncForWorkspace } from "./sync-retry";
import { createInterviewFixture, type InterviewFixture } from "./test-fixture";

describe.skipIf(!runPipelineIntegration)("interview sync retry (database)", () => {
  let fx: InterviewFixture;

  async function pendingSync(
    over: Partial<typeof interviews.$inferInsert> = {},
    sync: Partial<typeof interviewSyncs.$inferInsert> = {},
  ) {
    const [interview] = await db
      .insert(interviews)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: fx.applicationId,
        candidateId: fx.candidateId,
        jobId: fx.jobId,
        scheduledAt: new Date(Date.now() + 86_400_000),
        ...over,
      })
      .returning();
    const [row] = await db
      .insert(interviewSyncs)
      .values({
        workspaceId: fx.workspaceId,
        interviewId: interview!.id,
        provider: "google_calendar",
        operation: "upsert",
        status: "failed",
        attempts: 2,
        ...sync,
      })
      .returning();
    return { interview: interview!, sync: row! };
  }

  const stateOf = async (id: string) =>
    (await db.select().from(interviewSyncs).where(eq(interviewSyncs.id, id)))[0]!;

  beforeAll(async () => {
    fx = await createInterviewFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    await db.delete(interviews).where(eq(interviews.workspaceId, fx.workspaceId));
    m.gcalConfig.mockResolvedValue({ calendarId: "primary" });
    m.syncGCal.mockResolvedValue({ ok: true, eventId: "gcal-1" });
    m.updateGCal.mockResolvedValue(true);
    m.cancelGCal.mockResolvedValue(true);
  });

  it("retries an event for an interview that is still scheduled", async () => {
    const { sync } = await pendingSync();
    const result = await retryInterviewSyncForWorkspace({ workspaceId: fx.workspaceId, syncId: sync.id });
    expect(result.success).toBe(true);
    expect(m.syncGCal).toHaveBeenCalledTimes(1);
    expect((await stateOf(sync.id)).status).toBe("synced");
  });

  it("abandons instead of creating an event for a canceled interview", async () => {
    const { sync } = await pendingSync({ status: "canceled" });
    const result = await retryInterviewSyncForWorkspace({ workspaceId: fx.workspaceId, syncId: sync.id });
    expect(result.success).toBe(false);
    expect(m.syncGCal).not.toHaveBeenCalled();
    expect(await stateOf(sync.id)).toMatchObject({ status: "abandoned", nextRetryAt: null });
    expect((await stateOf(sync.id)).lastError).toMatch(/no longer scheduled/i);
  });

  it("abandons instead of creating an event for an interview in the past", async () => {
    const { sync } = await pendingSync({ scheduledAt: new Date(Date.now() - 86_400_000) });
    await retryInterviewSyncForWorkspace({ workspaceId: fx.workspaceId, syncId: sync.id });
    expect(m.syncGCal).not.toHaveBeenCalled();
    expect((await stateOf(sync.id)).status).toBe("abandoned");
  });

  it("abandons when the provider was disconnected", async () => {
    m.gcalConfig.mockResolvedValue(null);
    const { sync } = await pendingSync();
    await retryInterviewSyncForWorkspace({ workspaceId: fx.workspaceId, syncId: sync.id });
    expect(m.syncGCal).not.toHaveBeenCalled();
    expect((await stateOf(sync.id)).lastError).toMatch(/no longer connected/i);
  });

  it("still deletes the event of a canceled interview", async () => {
    const { sync } = await pendingSync(
      { status: "canceled", gcalEventId: "gcal-1" },
      { operation: "cancel" },
    );
    const result = await retryInterviewSyncForWorkspace({ workspaceId: fx.workspaceId, syncId: sync.id });
    expect(result.success).toBe(true);
    expect(m.cancelGCal).toHaveBeenCalledTimes(1);
  });

  it("describes the Google description from the candidate message, never the internal notes", async () => {
    const { sync } = await pendingSync({ notes: "INTERNAL ONLY", candidateMessage: "Bring a laptop" });
    await retryInterviewSyncForWorkspace({ workspaceId: fx.workspaceId, syncId: sync.id });
    expect(JSON.stringify(m.syncGCal.mock.calls)).toContain("Bring a laptop");
    expect(JSON.stringify(m.syncGCal.mock.calls)).not.toContain("INTERNAL ONLY");
  });

  it("disconnecting a provider abandons what was waiting for it", async () => {
    const { sync } = await pendingSync();
    const abandoned = await abandonProviderSyncs({
      workspaceId: fx.workspaceId,
      provider: "google_calendar",
      reason: "Google Calendar was disconnected.",
    });
    expect(abandoned).toBeGreaterThanOrEqual(1);
    expect((await stateOf(sync.id)).status).toBe("abandoned");
  });

  it("the retry cron does not claim a sync that an inline call is still running", async () => {
    const { interview } = await pendingSync();
    let claimedWhileRunning = -1;
    await trackInterviewSync({
      workspaceId: fx.workspaceId,
      interviewId: interview.id,
      provider: "zoom",
      operation: "upsert",
      isSuccess: Boolean,
      run: async () => {
        const claimed = await claimDueInterviewSyncs({ workerId: "cron", limit: 100 });
        claimedWhileRunning = claimed.filter(
          (row) => row.interviewId === interview.id && row.provider === "zoom",
        ).length;
        return true;
      },
    });
    expect(claimedWhileRunning).toBe(0);
  });
});
