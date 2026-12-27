import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  applications,
  db,
  jobStages,
  jobs,
  member,
  notifications,
  offers,
  workspaceSettings,
} from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
  emitRealtimeInvalidation: vi.fn(async () => undefined),
}));

import { transitionApplications } from "@/features/applications/transitions";
import { serializeJobStage, updateJobStageForApi } from "@/features/pipeline/service";
import { listPortalApplications } from "./applications-data";
import { loadCandidateExpectations } from "./expectations-data";
import { notifyOverdueResponses } from "./response-overdue";

const DAY = 86_400_000;

describe.skipIf(!runPipelineIntegration)("candidate expectations (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    await db.insert(member).values({
      id: randomUUID(),
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "admin",
      createdAt: new Date(),
    });
    await db.insert(workspaceSettings).values({ organizationId: fx.workspaceId });
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(async () => {
    await db.delete(applications).where(eq(applications.workspaceId, fx.workspaceId));
    await db.delete(notifications).where(eq(notifications.workspaceId, fx.workspaceId));
    await configure({ workspaceDays: null, showStatus: true });
    await db.update(jobStages).set({ candidateNextStep: null, candidateResponseDays: null }).where(eq(jobStages.jobId, fx.jobId));
    await db.update(jobs).set({ status: "open" }).where(eq(jobs.id, fx.jobId));
  });

  async function configure(input: { workspaceDays?: number | null; showStatus?: boolean }) {
    await db
      .update(workspaceSettings)
      .set({
        ...(input.workspaceDays !== undefined ? { candidateResponseDays: input.workspaceDays } : {}),
        ...(input.showStatus !== undefined ? { portalShowApplicationStatus: input.showStatus } : {}),
      })
      .where(eq(workspaceSettings.organizationId, fx.workspaceId));
  }
  const stage = (stageId: string, values: Partial<typeof jobStages.$inferInsert>) =>
    db.update(jobStages).set(values).where(eq(jobStages.id, stageId));

  async function apply(stageId = fx.stages.screening!.id) {
    const ids = await fx.addApplication({ stageId });
    await db.update(applications).set({ ownerId: fx.userId }).where(eq(applications.id, ids.applicationId));
    return ids;
  }

  async function seen(ids: { applicationId: string; candidateId: string }, workspaceId = fx.workspaceId) {
    const scope = { workspaceId, candidateId: ids.candidateId };
    const rows = await listPortalApplications({ workspaceId: fx.workspaceId, candidateId: ids.candidateId, withStages: true });
    const result = await loadCandidateExpectations(scope, rows, (row) => ({ shown: row.offerShown, pending: row.offerPending }));
    return result.get(ids.applicationId) ?? null;
  }

  const move = (applicationId: string, toStageId: string) =>
    transitionApplications({
      workspaceId: fx.workspaceId,
      actor: allowAllActor(fx.userId),
      applicationIds: [applicationId],
      transition: { kind: "move", toStageId, notifyCandidate: false },
    });
  const change = (applicationId: string, kind: "reactivate" | "reject") =>
    transitionApplications({
      workspaceId: fx.workspaceId,
      actor: allowAllActor(fx.userId),
      applicationIds: [applicationId],
      transition:
        kind === "reactivate"
          ? { kind, sendEmail: false }
          : { kind, rejection: { reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours: 24 } },
    });

  it("says nothing in an installation that configured nothing", async () => {
    expect(await seen(await apply())).toBeNull();
  });

  it("prefers the stage's time over the workspace's, and keeps the other workspace out", async () => {
    await configure({ workspaceDays: 30 });
    const ids = await apply();
    expect(await seen(ids)).toMatchObject({ days: 30, nextStep: null });
    await stage(fx.stages.screening!.id, { candidateResponseDays: 5, candidateNextStep: "A call." });
    expect(await seen(ids)).toMatchObject({ days: 5, nextStep: "A call." });
    expect(await seen(ids, "another-workspace")).toBeNull();
  });

  it("says nothing when status is hidden, the job is closed or an offer waits", async () => {
    await configure({ workspaceDays: 7 });
    const ids = await apply();
    await configure({ showStatus: false });
    expect(await seen(ids)).toBeNull();
    await configure({ showStatus: true });
    await db.update(jobs).set({ status: "closed" }).where(eq(jobs.id, fx.jobId));
    expect(await seen(ids)).toBeNull();
    await db.update(jobs).set({ status: "open" }).where(eq(jobs.id, fx.jobId));
    await db.insert(offers).values({
      workspaceId: fx.workspaceId,
      applicationId: ids.applicationId,
      candidateId: ids.candidateId,
      jobId: fx.jobId,
      status: "sent",
      title: "Offer",
      createdById: fx.userId,
    });
    expect(await seen(ids)).toBeNull();
  });

  it("keeps the same start through a held rejection, its undo and a second rejection", async () => {
    await configure({ workspaceDays: 7 });
    const ids = await apply();
    await move(ids.applicationId, fx.stages.interview!.id);
    const before = await seen(ids);
    for (const kind of ["reject", "reactivate", "reject"] as const) {
      await change(ids.applicationId, kind);
      expect(await seen(ids), kind).toEqual(before);
    }
  });

  it("does not restart the clock for an offer the candidate has not received", async () => {
    await configure({ workspaceDays: 7 });
    const ids = await apply(fx.stages.interview!.id);
    const before = await seen(ids);
    await move(ids.applicationId, fx.stages.offer!.id);
    expect(await seen(ids)).toEqual(before);
  });

  const notices = async () =>
    db
      .select({ userId: notifications.userId, type: notifications.type })
      .from(notifications)
      .where(and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.type, "candidate.response_overdue")));
  const later = () => new Date(Date.now() + 10 * DAY);

  it("tells the owner once that a date passed, even after they dismiss the notice", async () => {
    await configure({ workspaceDays: 7 });
    await apply();
    expect(await notifyOverdueResponses(new Date(), fx.workspaceId)).toBe(0);
    expect(await notifyOverdueResponses(later(), fx.workspaceId)).toBe(1);
    expect(await notices()).toEqual([{ userId: fx.userId, type: "candidate.response_overdue" }]);
    await db.delete(notifications).where(eq(notifications.workspaceId, fx.workspaceId));
    expect(await notifyOverdueResponses(later(), fx.workspaceId)).toBe(0);
    expect(await notices()).toEqual([]);
  });

  it("raises nothing for a held rejection, a hidden status or nothing configured", async () => {
    const ids = await apply();
    expect(await notifyOverdueResponses(later(), fx.workspaceId)).toBe(0);
    await configure({ workspaceDays: 7, showStatus: false });
    expect(await notifyOverdueResponses(later(), fx.workspaceId)).toBe(0);
    await configure({ showStatus: true });
    await change(ids.applicationId, "reject");
    expect(await notifyOverdueResponses(later(), fx.workspaceId)).toBe(0);
  });

  it("changes the candidate fields through the API only inside the key's workspace", async () => {
    const target = {
      jobId: fx.jobId,
      stageId: fx.stages.screening!.id,
      actorUserId: fx.userId,
      patch: { candidateNextStep: "  A call.  ", candidateResponseDays: 9 },
    };
    await expect(updateJobStageForApi({ ...target, workspaceId: "another-workspace" })).rejects.toThrow("Job not found.");
    const updated = await updateJobStageForApi({ ...target, workspaceId: fx.workspaceId });
    expect(serializeJobStage(updated)).toMatchObject({ candidateNextStep: "A call.", candidateResponseDays: 9 });
    const cleared = await updateJobStageForApi({
      ...target,
      workspaceId: fx.workspaceId,
      patch: { candidateNextStep: "", candidateResponseDays: null },
    });
    expect(serializeJobStage(cleared)).toMatchObject({ candidateNextStep: null, candidateResponseDays: null });
  });
});
