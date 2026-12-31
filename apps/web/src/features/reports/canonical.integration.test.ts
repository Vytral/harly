import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import {
  activityEvents,
  applicationStageHistory,
  applications,
  candidateDemographics,
  candidates,
  db,
  interviews,
  jobs,
  jobStages,
  offers,
  sampleDataItems,
  workspaceSettings,
  type JobStage,
  type StageKind,
} from "@harly/db";
import { archiveStage, createStage } from "@/features/pipeline/stage-lifecycle";
import { loadSampleData } from "@/features/sample-data/service";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const context = vi.hoisted(() => ({ workspaceId: "" }));

vi.mock("@/features/workspaces/permissions-server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/workspaces/permissions-server")>()),
  requirePermission: vi.fn(async () => ({ organization: { id: context.workspaceId } })),
  can: vi.fn(async () => true),
}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: context.workspaceId },
    user: { id: "viewer" },
    roleKey: "owner",
  })),
}));
vi.mock("@/lib/email/outbox-processor", () => ({
  enqueueEmailOutbox: vi.fn(async () => undefined),
}));

import {
  getApplicationsReceived,
  getHireStats,
  getDailySeries,
  getHiresByJob,
  getHiringKpis,
  getImportedLeftOut,
  getJobFunnel,
  getMonthlyCounts,
  getOfferAcceptance,
  getPopulationCounts,
  getSourceEffectiveness,
  getWorkspaceFunnel,
} from "./canonical";
import { getAdvancedHiringAnalytics } from "./advanced";
import { loadReportsData, getReportsData } from "./data";
import { buildScheduledReport } from "@/server/reports/scheduled";
import { getHiringPerformance } from "@/features/dashboard/widgets";
import { trailingMonths, type ReportWindow } from "./window";

/** Fixed window for every test: all of January 2026, UTC. */
const WINDOW: ReportWindow = {
  from: new Date("2026-01-01T00:00:00.000Z"),
  to: new Date("2026-02-01T00:00:00.000Z"),
  timeZone: "UTC",
  days: null,
};
const UNRESTRICTED_ACTOR = { scope: { jobAccess: "all" as const, departments: [], regions: [] } };

const day = (d: number, hour = 12) => new Date(Date.UTC(2026, 0, d, hour));

describe.skipIf(!runPipelineIntegration)("canonical hiring metrics (database)", () => {
  let fx: PipelineFixture;
  let stages: Partial<Record<StageKind, JobStage>>;
  let closedJobId: string;
  let closedStages: Partial<Record<StageKind, JobStage>>;

  beforeEach(async () => {
    fx = await createPipelineFixture();
    context.workspaceId = fx.workspaceId;
    stages = fx.stages;
    const closed = await fx.addJob();
    closedJobId = closed.jobId;
    closedStages = closed.stages;
    await db.update(jobs).set({ status: "closed" }).where(eq(jobs.id, closedJobId));
  });

  afterEach(async () => {
    await fx?.cleanup();
    vi.useRealTimers();
  });

  // ── helpers ────────────────────────────────────────────────────────────────

  async function candidate(deletedAt: Date | null = null) {
    const [row] = await db
      .insert(candidates)
      .values({
        workspaceId: fx.workspaceId,
        firstName: "Test",
        lastName: "Candidate",
        email: `candidate-${randomUUID()}@example.test`,
        deletedAt,
      })
      .returning({ id: candidates.id });
    return row.id;
  }

  async function application(input: {
    candidateId?: string;
    jobId?: string;
    stageId: string;
    status?: "active" | "hired" | "rejected" | "withdrawn";
    appliedAt: Date;
    updatedAt?: Date;
    source?: string | null;
  }) {
    const candidateId = input.candidateId ?? (await candidate());
    const [row] = await db
      .insert(applications)
      .values({
        workspaceId: fx.workspaceId,
        candidateId,
        jobId: input.jobId ?? fx.jobId,
        currentStageId: input.stageId,
        status: input.status ?? "active",
        appliedAt: input.appliedAt,
        updatedAt: input.updatedAt ?? input.appliedAt,
        source: input.source ?? null,
      })
      .returning({ id: applications.id });
    return { applicationId: row.id, candidateId };
  }

  async function move(applicationId: string, toStageId: string, at: Date) {
    await db.insert(applicationStageHistory).values({
      workspaceId: fx.workspaceId,
      applicationId,
      toStageId,
      fromStageId: null,
      movedById: fx.userId,
      createdAt: at,
    });
  }

  async function hire(input: { appliedAt: Date; hiredAt: Date; jobId?: string; source?: string | null; stageId?: string }) {
    const hiredStage = input.stageId ?? stages.hired!.id;
    const app = await application({
      appliedAt: input.appliedAt,
      stageId: hiredStage,
      status: "hired",
      jobId: input.jobId,
      source: input.source,
    });
    await move(app.applicationId, hiredStage, input.hiredAt);
    return app;
  }

  async function offer(input: {
    applicationId: string;
    candidateId: string;
    status: "accepted" | "declined" | "sent";
    decidedAt: Date | null;
    jobId?: string;
  }) {
    await db.insert(offers).values({
      workspaceId: fx.workspaceId,
      applicationId: input.applicationId,
      candidateId: input.candidateId,
      jobId: input.jobId ?? fx.jobId,
      status: input.status,
      title: "Engineer",
      createdById: fx.userId,
      decidedAt: input.decidedAt,
    });
  }

  // ── hires ──────────────────────────────────────────────────────────────────

  it("keeps tracked sample applications out of hires and applications received", async () => {
    await hire({ appliedAt: day(3), hiredAt: day(10) });
    await loadSampleData({
      workspaceId: fx.workspaceId,
      actorUserId: fx.userId,
      now: new Date(Date.UTC(2026, 0, 20, 12)),
    });

    expect(await getApplicationsReceived({ workspaceId: fx.workspaceId, window: WINDOW })).toBe(1);

    const [tracked] = await db
      .select({ id: sampleDataItems.entityId })
      .from(sampleDataItems)
      .where(and(eq(sampleDataItems.workspaceId, fx.workspaceId), eq(sampleDataItems.entityType, "application")))
      .limit(1);
    const [sampleApplication] = await db
      .select({ jobId: applications.jobId })
      .from(applications)
      .where(eq(applications.id, tracked.id));
    const [hiredStage] = await db
      .select({ id: jobStages.id })
      .from(jobStages)
      .where(and(eq(jobStages.jobId, sampleApplication.jobId), eq(jobStages.kind, "hired")));
    await db
      .update(applications)
      .set({ status: "hired", currentStageId: hiredStage.id })
      .where(eq(applications.id, tracked.id));
    await move(tracked.id, hiredStage.id, day(15));

    expect((await getHireStats({ workspaceId: fx.workspaceId, window: WINDOW })).hires).toBe(1);
  });

  it("keeps tracked sample candidates and jobs out of the population counts", async () => {
    const before = await getPopulationCounts(fx.workspaceId);
    await loadSampleData({
      workspaceId: fx.workspaceId,
      actorUserId: fx.userId,
      now: new Date(Date.UTC(2026, 0, 20, 12)),
    });
    const [sampleCandidates] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(sampleDataItems)
      .where(and(eq(sampleDataItems.workspaceId, fx.workspaceId), eq(sampleDataItems.entityType, "candidate")));
    expect(sampleCandidates.n).toBeGreaterThan(0);

    expect(await getPopulationCounts(fx.workspaceId)).toEqual(before);
  });

  it("keeps tracked sample interviews out of the interview series", async () => {
    await loadSampleData({
      workspaceId: fx.workspaceId,
      actorUserId: fx.userId,
      now: new Date(Date.UTC(2026, 0, 20, 12)),
    });
    const tracked = await db
      .select({ id: sampleDataItems.entityId })
      .from(sampleDataItems)
      .where(and(eq(sampleDataItems.workspaceId, fx.workspaceId), eq(sampleDataItems.entityType, "interview")));
    expect(tracked.length).toBeGreaterThan(0);
    for (const row of tracked) {
      await db.update(interviews).set({ scheduledAt: day(10), status: "scheduled" }).where(eq(interviews.id, row.id));
    }

    const series = await getDailySeries({ workspaceId: fx.workspaceId, window: { ...WINDOW, days: 31 } }, "interviews");
    expect(series.reduce((sum, point) => sum + point.count, 0)).toBe(0);
  });

  it("counts a hire once, dated by the latest transition into a hired-kind stage", async () => {
    const app = await application({ stageId: stages.applied!.id, appliedAt: day(5), status: "hired" });
    await move(app.applicationId, stages.hired!.id, day(15));
    await move(app.applicationId, stages.hired!.id, day(20));

    const stats = await getHireStats({ workspaceId: fx.workspaceId, window: WINDOW });
    expect(stats.hires).toBe(1);
    expect(stats.averageDays).toBe(15);
  });

  it("does not re-date a hire when its stage is merged into another hired stage", async () => {
    const actor = { workspaceId: fx.workspaceId, jobId: fx.jobId, actorUserId: fx.userId };
    const joined = await createStage({ ...actor, name: "Joined", kind: "hired" });
    await hire({ appliedAt: day(2), hiredAt: day(10) });

    // Archiving "Hired" into "Joined" writes a hired -> hired history row stamped "now",
    // which is bookkeeping, not a new hire.
    await archiveStage({ ...actor, stageId: stages.hired!.id, mergeIntoStageId: joined.id });

    const stats = await getHireStats({ workspaceId: fx.workspaceId, window: WINDOW });
    expect(stats.hires).toBe(1);
    expect(stats.averageDays).toBe(8);
  });

  it("does not count canceled interviews in the interview series", async () => {
    const { applicationId, candidateId } = await application({
      stageId: stages.interview!.id,
      appliedAt: day(2),
    });
    for (const [status, d] of [["scheduled", 10], ["completed", 11], ["canceled", 12]] as const) {
      await db.insert(interviews).values({
        workspaceId: fx.workspaceId,
        applicationId,
        candidateId,
        jobId: fx.jobId,
        status,
        scheduledAt: day(d),
      });
    }

    const series = await getDailySeries({ workspaceId: fx.workspaceId, window: { ...WINDOW, days: 31 } }, "interviews");
    const total = series.reduce((sum, point) => sum + point.count, 0);
    expect(total).toBe(2);
    expect(series.find((point) => point.key === "2026-01-12")?.count).toBe(0);
  });

  it("still recognises the Hired stage after it is renamed, because the kind is what counts", async () => {
    await db.update(jobStages).set({ name: "Closed won" }).where(eq(jobStages.id, stages.hired!.id));
    await hire({ appliedAt: day(2), hiredAt: day(10) });

    expect((await getHireStats({ workspaceId: fx.workspaceId, window: WINDOW })).hires).toBe(1);
  });

  it("falls back to activity events, then applied_at, for legacy hires with no stage history", async () => {
    const withActivity = await application({
      stageId: stages.applied!.id,
      appliedAt: day(2),
      status: "hired",
    });
    await db.insert(activityEvents).values([
      {
        workspaceId: fx.workspaceId,
        entityType: "application",
        entityId: withActivity.applicationId,
        type: "application.hired",
        createdAt: day(12),
      },
      {
        workspaceId: fx.workspaceId,
        entityType: "application",
        entityId: withActivity.applicationId,
        type: "application.hired",
        createdAt: day(20),
      },
    ]);
    // No history and no activity: the stable applied_at is the last resort,
    // so a later edit (updated_at) must not move the hire.
    await application({
      stageId: stages.applied!.id,
      appliedAt: day(3),
      status: "hired",
      updatedAt: day(13),
    });
    const lateEdit: ReportWindow = {
      ...WINDOW,
      from: new Date("2026-01-13T00:00:00.000Z"),
      to: new Date("2026-02-01T00:00:00.000Z"),
    };

    const stats = await getHireStats({ workspaceId: fx.workspaceId, window: WINDOW });
    expect(stats.hires).toBe(2);
    // Earliest activity (Jan 12) minus Jan 2 is 10 days; the legacy hire is dated Jan 3, 0 days.
    expect(stats.averageDays).toBe(5);
    expect(stats.medianDays).toBe(5);
    expect((await getHireStats({ workspaceId: fx.workspaceId, window: lateEdit })).hires).toBe(0);
  });

  it("does not count a candidate who was moved back out of Hired", async () => {
    const app = await application({ stageId: stages.screening!.id, appliedAt: day(3) });
    await move(app.applicationId, stages.hired!.id, day(10));
    await move(app.applicationId, stages.screening!.id, day(11));

    expect((await getHireStats({ workspaceId: fx.workspaceId, window: WINDOW })).hires).toBe(0);
  });

  it("does not count a hired-then-rejected application as a hire", async () => {
    const app = await application({
      stageId: stages.rejected!.id,
      appliedAt: day(3),
      status: "rejected",
    });
    await move(app.applicationId, stages.hired!.id, day(10));
    await move(app.applicationId, stages.rejected!.id, day(11));

    const kpis = await getHiringKpis({ workspaceId: fx.workspaceId, window: WINDOW });
    expect(kpis.hires).toBe(0);
    expect(kpis.applications).toBe(1);
  });

  it("excludes soft-deleted candidates and soft-deleted jobs, but keeps closed jobs", async () => {
    const deletedCandidate = await candidate(day(20));
    await hire({ appliedAt: day(2), hiredAt: day(10) });
    await application({ candidateId: deletedCandidate, stageId: stages.applied!.id, appliedAt: day(4) });
    const archivedJob = await fx.addJob();
    await db.update(jobs).set({ deletedAt: day(20) }).where(eq(jobs.id, archivedJob.jobId));
    await hire({ appliedAt: day(2), hiredAt: day(11), jobId: archivedJob.jobId, stageId: archivedJob.stages.hired!.id });
    await hire({ appliedAt: day(2), hiredAt: day(12), jobId: closedJobId, stageId: closedStages.hired!.id });

    const kpis = await getHiringKpis({ workspaceId: fx.workspaceId, window: WINDOW });
    expect(kpis.hires).toBe(2);
    // The fixture hire and the closed-job hire count; the deleted candidate and the deleted job do not.
    expect(kpis.applications).toBe(2);
    const byJob = await getHiresByJob({ workspaceId: fx.workspaceId, window: WINDOW });
    expect(byJob.get(closedJobId)).toBe(1);
    expect(byJob.get(archivedJob.jobId)).toBeUndefined();
  });

  it("computes time to hire, buckets and one-decimal rounding", async () => {
    const days = [10, 14.5, 20.5, 45, 80, 120];
    for (const [i, span] of days.entries()) {
      const appliedAt = new Date(Date.UTC(2025, 6, 1 + i));
      const hiredAt = new Date(appliedAt.getTime() + span * 86_400_000);
      await hire({ appliedAt, hiredAt });
    }
    const wide: ReportWindow = { ...WINDOW, from: new Date("2025-01-01T00:00:00.000Z"), to: new Date("2027-01-01T00:00:00.000Z") };

    const stats = await getHireStats({ workspaceId: fx.workspaceId, window: wide });
    // Buckets use whole days: 10 and 14.5 fall in 0-14d, 20.5 in 15-30d, and so on.
    expect(stats.measured).toBe(6);
    expect(stats.buckets.map((b) => b.count)).toEqual([2, 1, 1, 1, 1]);
    // Median of 10, 14.5, 20.5, 45, 80, 120 is (20.5 + 45) / 2.
    expect(stats.medianDays).toBe(32.8);
    expect(stats.averageDays).toBe(Math.round(((10 + 14.5 + 20.5 + 45 + 80 + 120) / 6) * 10) / 10);
  });

  it("uses half-open window boundaries for applications and hire dates", async () => {
    await application({ stageId: stages.applied!.id, appliedAt: WINDOW.from });
    await application({ stageId: stages.applied!.id, appliedAt: WINDOW.to });
    await application({ stageId: stages.applied!.id, appliedAt: new Date(WINDOW.from.getTime() - 1) });
    // Applied before the window, so these hires do not add to applications received.
    const appliedBefore = new Date("2025-12-20T00:00:00.000Z");
    await hire({ appliedAt: appliedBefore, hiredAt: WINDOW.from });
    await hire({ appliedAt: appliedBefore, hiredAt: WINDOW.to });

    expect(await getApplicationsReceived({ workspaceId: fx.workspaceId, window: WINDOW })).toBe(1);
    expect((await getHireStats({ workspaceId: fx.workspaceId, window: WINDOW })).hires).toBe(1);
  });

  // ── offers ─────────────────────────────────────────────────────────────────

  it("measures acceptance by decision date, ignores undecided and deleted-candidate offers, and is null with none", async () => {
    const a = await application({ stageId: stages.offer!.id, appliedAt: day(1) });
    await offer({ applicationId: a.applicationId, candidateId: a.candidateId, status: "accepted", decidedAt: day(10) });
    const b = await application({ stageId: stages.offer!.id, appliedAt: day(1) });
    await offer({ applicationId: b.applicationId, candidateId: b.candidateId, status: "declined", decidedAt: day(11) });
    const c = await application({ stageId: stages.offer!.id, appliedAt: day(1) });
    await offer({ applicationId: c.applicationId, candidateId: c.candidateId, status: "accepted", decidedAt: new Date("2026-02-05T00:00:00.000Z") });
    const d = await application({ stageId: stages.offer!.id, appliedAt: day(1) });
    await offer({ applicationId: d.applicationId, candidateId: d.candidateId, status: "sent", decidedAt: null });
    const deleted = await candidate(day(15));
    const e = await application({ candidateId: deleted, stageId: stages.offer!.id, appliedAt: day(1) });
    await offer({ applicationId: e.applicationId, candidateId: deleted, status: "accepted", decidedAt: day(12) });

    const acceptance = await getOfferAcceptance({ workspaceId: fx.workspaceId, window: WINDOW });
    expect(acceptance).toEqual({ accepted: 1, declined: 1, rate: 50 });

    const empty: ReportWindow = { ...WINDOW, from: new Date("2026-03-01T00:00:00.000Z"), to: new Date("2026-04-01T00:00:00.000Z") };
    expect(await getOfferAcceptance({ workspaceId: fx.workspaceId, window: empty })).toEqual({
      accepted: 0,
      declined: 0,
      rate: null,
    });
  });

  it("reports and dashboard read one acceptance number", async () => {
    const now = new Date("2026-01-31T12:00:00.000Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);

    const a = await application({ stageId: stages.offer!.id, appliedAt: day(1) });
    await offer({ applicationId: a.applicationId, candidateId: a.candidateId, status: "accepted", decidedAt: day(20) });
    const b = await application({ stageId: stages.offer!.id, appliedAt: day(1) });
    await offer({ applicationId: b.applicationId, candidateId: b.candidateId, status: "declined", decidedAt: day(21) });
    const c = await application({ stageId: stages.offer!.id, appliedAt: day(1) });
    await offer({ applicationId: c.applicationId, candidateId: c.candidateId, status: "accepted", decidedAt: day(22) });

    const reports = await loadReportsData({ workspaceId: fx.workspaceId, days: 30, now, actor: UNRESTRICTED_ACTOR });
    const dashboard = await getHiringPerformance();

    expect(reports.summary.offerAcceptRate).toBe(67);
    expect(dashboard.metrics.offerAcceptance.value).toBe(reports.summary.offerAcceptRate);
    expect(reports.summary.offers).toEqual({ accepted: 2, declined: 1 });
  });

  // ── funnel and jobs ────────────────────────────────────────────────────────

  it("counts applications that ever reached each kind, against applications received", async () => {
    const a1 = await application({ stageId: stages.interview!.id, appliedAt: day(5) });
    await move(a1.applicationId, stages.screening!.id, day(6));
    await move(a1.applicationId, stages.interview!.id, day(7));

    const a2 = await application({ stageId: stages.screening!.id, appliedAt: day(6) });
    await move(a2.applicationId, stages.screening!.id, day(6, 13));

    const a3 = await application({ stageId: stages.hired!.id, appliedAt: day(7), status: "hired" });
    await move(a3.applicationId, stages.screening!.id, day(8));
    await move(a3.applicationId, stages.interview!.id, day(9));
    await move(a3.applicationId, stages.offer!.id, day(10));
    await move(a3.applicationId, stages.hired!.id, day(11));

    await application({ stageId: stages.applied!.id, appliedAt: day(8) });
    await application({ stageId: stages.applied!.id, appliedAt: new Date("2026-02-05T00:00:00.000Z") });

    const funnel = await getWorkspaceFunnel({ workspaceId: fx.workspaceId, window: WINDOW });
    expect(funnel.applicationsReceived).toBe(4);
    const reached = Object.fromEntries(funnel.stages.map((s) => [s.kind, s.reached]));
    expect(reached).toEqual({ applied: 4, screening: 3, interview: 2, offer: 1, hired: 1 });
    expect(funnel.stages.find((s) => s.kind === "screening")?.pct).toBe(75);
    expect(funnel.stages.find((s) => s.kind === "hired")?.activeNow).toBe(0);
    expect(funnel.stages.find((s) => s.kind === "interview")?.activeNow).toBe(1);
  });

  it("lists a job's active stages in order with reach counts", async () => {
    const a1 = await application({ stageId: stages.interview!.id, appliedAt: day(5) });
    await move(a1.applicationId, stages.screening!.id, day(6));
    await move(a1.applicationId, stages.interview!.id, day(7));
    await application({ stageId: stages.applied!.id, appliedAt: day(9) });

    const funnel = await getJobFunnel({ workspaceId: fx.workspaceId, jobId: fx.jobId, window: WINDOW });
    expect(funnel.applicationsReceived).toBe(2);
    const byName = Object.fromEntries(funnel.stages.map((s) => [s.name, s.reached]));
    // The second application sits in Applied now, so it has reached Applied.
    expect(byName).toMatchObject({ Applied: 1, Screening: 1, Interview: 1, Hired: 0 });
    expect(funnel.stages.map((s) => s.name)).toEqual(["Applied", "Screening", "Interview", "Offer", "Hired", "Rejected"]);
  });

  it("breaks sources into applications and hires, with a null conversion when there are no applications", async () => {
    await application({ stageId: stages.applied!.id, appliedAt: day(3), source: "referral" });
    await hire({ appliedAt: day(3), hiredAt: day(9), source: "referral" });
    await application({ stageId: stages.applied!.id, appliedAt: day(4), source: null });

    const rows = await getSourceEffectiveness({ workspaceId: fx.workspaceId, window: WINDOW });
    const referral = rows.find((r) => r.source === "referral");
    expect(referral).toEqual({ source: "referral", applications: 2, hires: 1, conversion: 50 });
    expect(rows.find((r) => r.source === "unknown")?.conversion).toBe(0);
  });

  it("measures source conversion on the applications cohort, never above 100%", async () => {
    // Applied before the window, hired inside it: not part of the cohort.
    await hire({ appliedAt: new Date("2025-12-10T00:00:00.000Z"), hiredAt: day(5), source: "referral" });
    await hire({ appliedAt: new Date("2025-12-11T00:00:00.000Z"), hiredAt: day(6), source: "referral" });
    // Applied inside the window, hired after it ends: still hired from this cohort.
    await hire({ appliedAt: day(20), hiredAt: new Date("2026-02-10T00:00:00.000Z"), source: "referral" });

    const rows = await getSourceEffectiveness({ workspaceId: fx.workspaceId, window: WINDOW });
    expect(rows.find((r) => r.source === "referral")).toEqual({
      source: "referral",
      applications: 1,
      hires: 1,
      conversion: 100,
    });
    for (const row of rows) expect(row.conversion ?? 0).toBeLessThanOrEqual(100);
  });

  // ── diversity ──────────────────────────────────────────────────────────────

  it("leaves imported people out of received, funnel, sources and time to hire, and says how many", async () => {
    const scope = { workspaceId: fx.workspaceId, window: WINDOW };
    await hire({ appliedAt: day(3), hiredAt: day(10), source: "linkedin" });
    await hire({ appliedAt: day(4), hiredAt: day(5), source: "csv_import" });
    await application({ appliedAt: day(6), stageId: stages.screening!.id, source: "csv_import" });
    // Imported before the window and hired in it: left out of time to hire only here.
    await hire({ appliedAt: new Date(Date.UTC(2025, 10, 1)), hiredAt: day(12), source: "csv_import" });

    expect(await getApplicationsReceived(scope)).toBe(1);
    const stats = await getHireStats(scope);
    // They were hired in Harly, so they are hires; how long it took is not known.
    expect(stats).toMatchObject({ hires: 3, measured: 1, averageDays: 7, medianDays: 7 });
    expect(await getImportedLeftOut(scope)).toBe(3);

    const funnel = await getWorkspaceFunnel(scope);
    expect(funnel.applicationsReceived).toBe(1);
    expect(funnel.stages.find((stage) => stage.kind === "screening")?.reached).toBe(0);
    expect((await getJobFunnel({ ...scope, jobId: fx.jobId })).applicationsReceived).toBe(1);
    expect(await getSourceEffectiveness(scope)).toEqual([
      { source: "linkedin", applications: 1, hires: 1, conversion: 100 },
    ]);
    expect([...(await getMonthlyCounts(scope, "applications")).values()]).toEqual([1]);
    expect([...(await getMonthlyCounts(scope, "hires")).values()]).toEqual([3]);
  });

  it("suppresses diversity cells with fewer than five applicants", async () => {
    for (let i = 0; i < 5; i++) {
      const { candidateId } = await application({ stageId: stages.applied!.id, appliedAt: day(3 + i) });
      await db.insert(candidateDemographics).values({
        workspaceId: fx.workspaceId,
        candidateId,
        gender: "female",
        consentAt: day(1),
      });
    }
    for (let i = 0; i < 2; i++) {
      const { candidateId } = await application({ stageId: stages.applied!.id, appliedAt: day(3 + i) });
      await db.insert(candidateDemographics).values({
        workspaceId: fx.workspaceId,
        candidateId,
        gender: "male",
        consentAt: day(1),
      });
    }

    const analytics = await getAdvancedHiringAnalytics({ workspaceId: fx.workspaceId, window: WINDOW, actor: UNRESTRICTED_ACTOR });
    const female = analytics.diversity.find((row) => row.dimension === "gender" && row.value === "female");
    const male = analytics.diversity.find((row) => row.dimension === "gender" && row.value === "male");
    expect(female).toMatchObject({ suppressed: false, applicants: 5, hires: 0 });
    expect(male).toEqual({ dimension: "gender", value: "male", suppressed: true });
    expect(male).not.toHaveProperty("applicants");
  });

  it("applies the diversity size threshold to people, not to applications", async () => {
    // One candidate who applied five times is one person, not a five-person group.
    const candidateId = await candidate();
    await db.insert(candidateDemographics).values({
      workspaceId: fx.workspaceId,
      candidateId,
      gender: "nonbinary",
      consentAt: day(1),
    });
    for (let i = 0; i < 5; i++) {
      await application({ candidateId, stageId: stages.applied!.id, appliedAt: day(3 + i) , jobId: (await fx.addJob()).jobId });
    }

    const analytics = await getAdvancedHiringAnalytics({ workspaceId: fx.workspaceId, window: WINDOW, actor: UNRESTRICTED_ACTOR });
    const cell = analytics.diversity.find((row) => row.dimension === "gender" && row.value === "nonbinary");
    expect(cell).toEqual({ dimension: "gender", value: "nonbinary", suppressed: true });
  });

  it("hides a small non-zero hire count inside an otherwise large group", async () => {
    for (let i = 0; i < 6; i++) {
      const { candidateId } = await application({ stageId: stages.applied!.id, appliedAt: day(3 + i) });
      await db.insert(candidateDemographics).values({
        workspaceId: fx.workspaceId,
        candidateId,
        gender: "female",
        consentAt: day(1),
      });
    }
    const hired = await hire({ appliedAt: day(4), hiredAt: day(12) });
    await db.insert(candidateDemographics).values({
      workspaceId: fx.workspaceId,
      candidateId: hired.candidateId,
      gender: "female",
      consentAt: day(1),
    });

    const analytics = await getAdvancedHiringAnalytics({ workspaceId: fx.workspaceId, window: WINDOW, actor: UNRESTRICTED_ACTOR });
    const cell = analytics.diversity.find((row) => row.dimension === "gender" && row.value === "female");
    expect(cell).toMatchObject({ suppressed: false, people: 7, hires: null, conversion: null });
  });

  // ── time zone ──────────────────────────────────────────────────────────────

  it("buckets months in the workspace time zone, not UTC", async () => {
    await db.insert(workspaceSettings).values({
      organizationId: fx.workspaceId,
      timezone: "America/Los_Angeles",
    });
    // 2026-02-01 07:30Z is still January 31 in Los Angeles.
    await application({ stageId: stages.applied!.id, appliedAt: new Date("2026-02-01T07:30:00.000Z") });

    const now = new Date("2026-02-15T12:00:00.000Z");
    const { keys, window } = trailingMonths(3, "America/Los_Angeles", now);
    const counts = await getMonthlyCounts({ workspaceId: fx.workspaceId, window }, "applications");
    expect(keys).toEqual(["2025-12", "2026-01", "2026-02"]);
    expect(counts.get("2026-01")).toBe(1);
    expect(counts.get("2026-02")).toBeUndefined();
  });

  // ── parity across surfaces ─────────────────────────────────────────────────

  it("gives the scheduled email the same totals as the Reports page", async () => {
    const now = new Date("2026-01-31T12:00:00.000Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);

    await hire({ appliedAt: day(3), hiredAt: day(20), source: "linkedin" });
    await application({ stageId: stages.applied!.id, appliedAt: day(25), source: "linkedin" });
    await application({ stageId: stages.applied!.id, appliedAt: day(26) });

    const page = await getReportsData(30);
    const scheduled = await buildScheduledReport({
      workspaceId: fx.workspaceId,
      name: "Weekly",
      reportType: "hiring_overview",
      now,
      actor: UNRESTRICTED_ACTOR,
    });

    expect(scheduled.data.summary).toEqual(page.summary);
    expect(scheduled.data.funnel).toEqual(page.funnel);
    expect(scheduled.data.sources).toEqual(page.sources);
    expect(scheduled.html).toContain(`Applications received: <strong>${page.summary.applications}</strong>`);
    expect(scheduled.html).toContain(`Hires: <strong>${page.summary.hires}</strong>`);
    expect(page.summary.applications).toBe(3);
    expect(page.summary.hires).toBe(1);
  });

  it("keeps the dashboard's hires consistent with the canonical KPIs for the same window", async () => {
    const now = new Date("2026-01-31T12:00:00.000Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    await hire({ appliedAt: day(20), hiredAt: day(25) });

    const dashboard = await getHiringPerformance();
    const series = dashboard.series.hires.reduce((total, point) => total + point.value, 0);
    expect(dashboard.metrics.hires.value).toBe(1);
    expect(series).toBe(1);
  });
});
