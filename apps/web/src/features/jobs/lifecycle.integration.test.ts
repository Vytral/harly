import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import {
  applications,
  db,
  domainEventOutbox,
  interviews,
  jobApprovalRequests,
  jobs,
  offers,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

/**
 * The job lifecycle against a real Postgres: every status change goes through
 * one service, persists its event and keeps the data rules (publish blockers,
 * original publication date, nothing alive when trashing, openings filled).
 *
 *   RUN_PIPELINE_STAGE_INTEGRATION=1 DATABASE_URL=... pnpm --filter web exec vitest run \
 *     src/features/jobs/lifecycle.integration.test.ts
 */
const webhook = vi.hoisted(() => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
const audit = vi.hoisted(() => ({ logAuditEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/webhooks/emit", () => webhook);
vi.mock("@/lib/audit-log", () => audit);

import {
  changeJobStatus,
  closeExpiredJobs,
  getJobTrashImpact,
  onApplicationHired,
  recordJobUpdated,
  restoreTrashedJob,
  trashJobSafely,
} from "./lifecycle";

describe.skipIf(!runPipelineIntegration)("job lifecycle (database)", () => {
  let fx: PipelineFixture;
  const actor = { userId: null, email: null } as const;

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(() => {
    webhook.emitWebhookEvent.mockClear();
    audit.logAuditEvent.mockClear();
  });

  async function draftJob(overrides: Partial<typeof jobs.$inferInsert> = {}) {
    const { jobId } = await fx.addJob();
    await db
      .update(jobs)
      .set({ status: "draft", publishedAt: null, ...overrides })
      .where(eq(jobs.id, jobId));
    return jobId;
  }

  async function change(
    jobId: string,
    status: "draft" | "open" | "closed",
    extra: Partial<Parameters<typeof changeJobStatus>[0]> = {},
  ) {
    return changeJobStatus({
      workspaceId: fx.workspaceId,
      jobId,
      status,
      actor,
      source: "dashboard",
      ...extra,
    });
  }

  async function row(jobId: string) {
    const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
    return job!;
  }

  async function eventsFor(jobId: string, name: string) {
    return db
      .select()
      .from(domainEventOutbox)
      .where(and(eq(domainEventOutbox.aggregateId, jobId), eq(domainEventOutbox.eventName, name)));
  }

  it("publishes, emits job.published once and writes the audit entry", async () => {
    const jobId = await draftJob();

    const result = await change(jobId, "open");

    expect(result).toMatchObject({ ok: true, changed: true, previousStatus: "draft" });
    const job = await row(jobId);
    expect(job.status).toBe("open");
    expect(job.publishedAt).toBeInstanceOf(Date);
    expect(await eventsFor(jobId, "job.published")).toHaveLength(1);
    expect(webhook.emitWebhookEvent).toHaveBeenCalledWith(
      fx.workspaceId,
      "job.published",
      expect.objectContaining({ job: expect.objectContaining({ id: jobId }) }),
      expect.anything(),
    );
    expect(audit.logAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: "job.status_changed", resourceId: jobId }),
    );

    // Repeating it is a no-op: no second event.
    await expect(change(jobId, "open")).resolves.toMatchObject({ ok: true, changed: false });
    expect(await eventsFor(jobId, "job.published")).toHaveLength(1);
  });

  it("refuses to publish without readable content or with a past apply-until date", async () => {
    const empty = await draftJob({ description: "" });
    await expect(change(empty, "open")).resolves.toEqual({
      ok: false,
      code: "descriptionRequired",
    });
    expect((await row(empty)).status).toBe("draft");

    const past = await draftJob({ validThrough: new Date(Date.now() - 60_000) });
    await expect(change(past, "open")).resolves.toEqual({ ok: false, code: "validThroughPast" });
    expect(await eventsFor(past, "job.published")).toHaveLength(0);
  });

  it("keeps the original publication date when a closed job is reopened", async () => {
    const jobId = await draftJob();
    await change(jobId, "open");
    const firstPublishedAt = (await row(jobId)).publishedAt!;

    await change(jobId, "closed", { closedReason: "on_hold" });
    const closed = await row(jobId);
    expect(closed).toMatchObject({ status: "closed", closedReason: "on_hold" });
    expect(closed.closedAt).toBeInstanceOf(Date);
    expect(closed.publishedAt?.getTime()).toBe(firstPublishedAt.getTime());
    expect(await eventsFor(jobId, "job.closed")).toHaveLength(1);

    await new Promise((resolve) => setTimeout(resolve, 15));
    await change(jobId, "open");
    const reopened = await row(jobId);
    expect(reopened.publishedAt?.getTime()).toBe(firstPublishedAt.getTime());
    expect(reopened.closedAt).toBeNull();
    expect(reopened.closedReason).toBeNull();
    expect(await eventsFor(jobId, "job.published")).toHaveLength(2);
  });

  it("unpublishing returns the job to draft, emits job.updated and keeps the publication date", async () => {
    const jobId = await draftJob();
    await change(jobId, "open");
    const { publishedAt } = await row(jobId);

    await change(jobId, "draft");

    const job = await row(jobId);
    expect(job.status).toBe("draft");
    expect(job.publishedAt?.getTime()).toBe(publishedAt?.getTime());
    const [event] = await eventsFor(jobId, "job.updated");
    expect(event?.payload).toMatchObject({ change: "unpublished", previousStatus: "open" });
  });

  it("records public to internal edits in the job event and audit metadata", async () => {
    const jobId = await draftJob({ visibility: "public" });
    const [job] = await db.update(jobs)
      .set({ visibility: "internal" })
      .where(eq(jobs.id, jobId))
      .returning();
    const effects = await db.transaction((tx) => recordJobUpdated(tx, {
      job: job!,
      previousVisibility: "public",
      actor,
      source: "dashboard",
    }));

    await effects.publish();

    const [event] = await eventsFor(jobId, "job.updated");
    expect(event?.payload).toMatchObject({
      change: "edited",
      visibilityChange: { from: "public", to: "internal" },
    });
    expect(audit.logAuditEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: "job.updated",
      resourceId: jobId,
      metadata: expect.objectContaining({
        visibilityChange: { from: "public", to: "internal" },
      }),
    }));
  });

  it("holds publishing while an approval request is pending, but not for that request", async () => {
    const jobId = await draftJob();
    const [request] = await db
      .insert(jobApprovalRequests)
      .values({
        workspaceId: fx.workspaceId,
        jobId,
        requesterId: fx.userId,
        approverId: fx.userId,
      })
      .returning();

    await expect(change(jobId, "open")).resolves.toEqual({ ok: false, code: "pendingApproval" });
    await expect(
      change(jobId, "open", { source: "approval", approvalRequestId: request!.id }),
    ).resolves.toMatchObject({ ok: true, changed: true });
  });

  it("allows only one pending approval request per job", async () => {
    const jobId = await draftJob();
    const values = {
      workspaceId: fx.workspaceId,
      jobId,
      requesterId: fx.userId,
      approverId: fx.userId,
    };
    await db.insert(jobApprovalRequests).values(values);

    await expect(db.insert(jobApprovalRequests).values(values)).rejects.toThrow();
  });

  describe("filling the openings", () => {
    async function hire(jobId: string) {
      const stageId = (await fx.addJob()).stages.hired!.id;
      const { applicationId } = await fx.addApplication({ stageId, status: "hired", jobId });
      return applicationId;
    }

    it("closes the job as filled when hires reach the openings, once", async () => {
      const jobId = await draftJob({ openings: 2 });
      await change(jobId, "open");

      await hire(jobId);
      const afterOne = await db.transaction((tx) =>
        onApplicationHired({ tx, workspaceId: fx.workspaceId, jobId }),
      );
      expect(afterOne).toBeNull();
      expect((await row(jobId)).status).toBe("open");

      await hire(jobId);
      const afterTwo = await db.transaction((tx) =>
        onApplicationHired({ tx, workspaceId: fx.workspaceId, jobId }),
      );
      expect(afterTwo).not.toBeNull();
      await afterTwo!.publish();

      expect(await row(jobId)).toMatchObject({ status: "closed", closedReason: "filled" });
      expect(webhook.emitWebhookEvent).toHaveBeenCalledWith(
        fx.workspaceId,
        "job.closed",
        expect.objectContaining({ reason: "filled" }),
        expect.anything(),
      );

      // A third hire on an already closed job changes nothing.
      await expect(
        db.transaction((tx) => onApplicationHired({ tx, workspaceId: fx.workspaceId, jobId })),
      ).resolves.toBeNull();
    });
  });

  it("closes expired jobs with the reason expired and leaves live ones alone", async () => {
    const expired = await draftJob({ description: "Real description for the role." });
    await change(expired, "open");
    await db
      .update(jobs)
      .set({ validThrough: new Date(Date.now() - 3_600_000) })
      .where(eq(jobs.id, expired));
    const live = await draftJob({ validThrough: new Date(Date.now() + 3_600_000) });
    await change(live, "open");

    const result = await closeExpiredJobs();

    expect(result.closed).toBeGreaterThanOrEqual(1);
    expect(await row(expired)).toMatchObject({ status: "closed", closedReason: "expired" });
    expect((await row(live)).status).toBe("open");
    const [event] = await eventsFor(expired, "job.closed");
    expect(event?.payload).toMatchObject({ reason: "expired" });
  });

  describe("trashing", () => {
    const lifecycle = () => ({ workspaceId: fx.workspaceId, actor, source: "dashboard" as const });

    it("refuses while candidates, interviews or offers are alive, naming each", async () => {
      const jobId = await draftJob();
      await change(jobId, "open");
      const stages = (await fx.addJob()).stages;
      const { applicationId, candidateId } = await fx.addApplication({
        stageId: stages.applied!.id,
        jobId,
      });
      await db.insert(interviews).values({
        workspaceId: fx.workspaceId,
        applicationId,
        jobId,
        candidateId,
        scheduledAt: new Date(Date.now() + 86_400_000),
        createdById: fx.userId,
      } as typeof interviews.$inferInsert);
      await db.insert(offers).values({
        workspaceId: fx.workspaceId,
        applicationId,
        candidateId,
        jobId,
        title: "Offer",
        createdById: fx.userId,
      } as typeof offers.$inferInsert);

      const result = await trashJobSafely({ ...lifecycle(), jobId });

      expect(result).toMatchObject({
        ok: false,
        code: "jobHasActiveWork",
        impact: { activeApplications: 1, scheduledInterviews: 1, openOffers: 1 },
      });
      expect((await row(jobId)).deletedAt).toBeNull();
      await expect(getJobTrashImpact(fx.workspaceId, jobId)).resolves.toEqual({
        activeApplications: 1,
        scheduledInterviews: 1,
        openOffers: 1,
      });
    });

    it("trashing closes the job, cancels a pending approval and restoring returns a draft", async () => {
      const jobId = await draftJob();
      await change(jobId, "open");
      await db.insert(jobApprovalRequests).values({
        workspaceId: fx.workspaceId,
        jobId,
        requesterId: fx.userId,
        approverId: fx.userId,
        status: "pending",
      });

      const trashed = await trashJobSafely({ ...lifecycle(), jobId });

      expect(trashed).toMatchObject({ ok: true });
      expect(await row(jobId)).toMatchObject({ status: "closed", closedReason: "cancelled" });
      expect((await row(jobId)).deletedAt).toBeInstanceOf(Date);
      expect(audit.logAuditEvent).toHaveBeenCalledWith(
        expect.objectContaining({ action: "job.trashed", resourceId: jobId }),
      );
      const pending = await db
        .select()
        .from(jobApprovalRequests)
        .where(and(eq(jobApprovalRequests.jobId, jobId), eq(jobApprovalRequests.status, "pending")));
      expect(pending).toHaveLength(0);

      const restored = await restoreTrashedJob({ ...lifecycle(), jobId });
      expect(restored).toMatchObject({ ok: true });
      expect(await row(jobId)).toMatchObject({
        status: "draft",
        deletedAt: null,
        closedAt: null,
        closedReason: null,
      });
    });

    it("a rejected application does not block trashing", async () => {
      const jobId = await draftJob();
      await change(jobId, "open");
      const stages = (await fx.addJob()).stages;
      await fx.addApplication({ stageId: stages.rejected!.id, status: "rejected", jobId });
      await db
        .update(applications)
        .set({ status: "rejected" })
        .where(eq(applications.jobId, jobId));

      await expect(trashJobSafely({ ...lifecycle(), jobId })).resolves.toMatchObject({ ok: true });
    });
  });
});
