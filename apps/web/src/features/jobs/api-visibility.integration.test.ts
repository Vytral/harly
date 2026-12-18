import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import { candidates, db, jobs } from "@harly/db";

import { createApplication } from "@/features/applications/create-application";
import { createApplicationForApi } from "@/features/applications/service";
import { listPortalApplications } from "@/features/portal/applications-data";
import { publicJobVisibilityConditions } from "@/features/jobs/visibility";
import { testApiAccess } from "@/test-support/api-access";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

import { createJobForApi, getJobForApi, listJobsForApi } from "./service";

vi.mock("@/server/webhooks/emit", () => ({
  emitWebhookEvent: vi.fn(async () => undefined),
}));

describe.skipIf(!runPipelineIntegration)(
  "publishable key job visibility",
  () => {
    let fx: PipelineFixture;
    let draftId: string;
    let closedId: string;
    let internalId: string;
    let candidateId: string;

    beforeAll(async () => {
      fx = await createPipelineFixture();
      draftId = (await fx.addJob()).jobId;
      closedId = (await fx.addJob()).jobId;
      internalId = (await fx.addJob()).jobId;
      await db.update(jobs).set({ status: "draft" }).where(eq(jobs.id, draftId));
      await db
        .update(jobs)
        .set({ status: "closed" })
        .where(eq(jobs.id, closedId));
      await db
        .update(jobs)
        .set({ visibility: "internal" })
        .where(eq(jobs.id, internalId));
      await db
        .update(jobs)
        .set({ validThrough: new Date(Date.now() - 86_400_000) })
        .where(eq(jobs.id, closedId));
      const [candidate] = await db
        .insert(candidates)
        .values({
          workspaceId: fx.workspaceId,
          firstName: "Visibility",
          lastName: "Candidate",
          email: `visibility-${fx.workspaceId}@example.test`,
        })
        .returning({ id: candidates.id });
      candidateId = candidate.id;
    });
    afterAll(async () => {
      await fx?.cleanup();
    });

    it("lists only public jobs when publicOnly is set", async () => {
      const publicRows = await listJobsForApi({
        workspaceId: fx.workspaceId,
        viewer: testApiAccess(fx.workspaceId, fx.userId),
        publicOnly: true,
        cursor: null,
        limit: 50,
      });
      expect(publicRows.map((job) => job.id)).toEqual([fx.jobId]);

      const allRows = await listJobsForApi({
        workspaceId: fx.workspaceId,
        viewer: testApiAccess(fx.workspaceId, fx.userId),
        cursor: null,
        limit: 50,
      });
      expect(allRows.map((job) => job.id).sort()).toEqual(
        [fx.jobId, draftId, closedId, internalId].sort(),
      );
    });

    it("keeps omitted REST create visibility at legacy public regardless of workspace default", async () => {
      const created = await createJobForApi({
        workspaceId: fx.workspaceId,
        actorUserId: fx.userId,
        values: {
          title: "API-created role",
          description: "A role created through the REST service.",
          employmentType: "full_time",
          workplaceType: "remote",
        },
      });
      expect(created.visibility).toBe("public");
    });

    it("hides draft and closed jobs from a publishable get", async () => {
      await expect(
        getJobForApi({ workspaceId: fx.workspaceId, jobId: draftId, publicOnly: true }),
      ).rejects.toThrow("Job not found.");
      await expect(
        getJobForApi({ workspaceId: fx.workspaceId, jobId: closedId, publicOnly: true }),
      ).rejects.toThrow("Job not found.");
      await expect(
        getJobForApi({ workspaceId: fx.workspaceId, jobId: internalId, publicOnly: true }),
      ).rejects.toThrow("Job not found.");
      await expect(
        getJobForApi({ workspaceId: fx.workspaceId, jobId: draftId }),
      ).resolves.toMatchObject({ id: draftId });
    });

    it("refuses an application to a draft or closed job on every key type", async () => {
      for (const jobId of [draftId, closedId]) {
        await expect(
          createApplicationForApi({ workspaceId: fx.workspaceId, jobId, candidateId }),
        ).rejects.toMatchObject({ status: 422 });
      }
      await expect(
        createApplicationForApi({
          workspaceId: fx.workspaceId,
          jobId: fx.jobId,
          candidateId,
        }),
      ).resolves.toMatchObject({ jobId: fx.jobId });
    });

    it("keeps an existing candidate application accessible after the job becomes internal", async () => {
      const { applicationId, candidateId: appliedCandidateId } = await fx.addApplication({
        stageId: fx.stages.applied!.id,
        jobId: fx.jobId,
      });
      await db.update(jobs).set({ visibility: "internal" }).where(eq(jobs.id, fx.jobId));

      const publiclyDiscoverable = await db
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(eq(jobs.id, fx.jobId), publicJobVisibilityConditions()));
      expect(publiclyDiscoverable).toHaveLength(0);

      const retained = await listPortalApplications({
        workspaceId: fx.workspaceId,
        candidateId: appliedCandidateId,
        withStages: true,
      });
      expect(retained.map((application) => application.id)).toContain(applicationId);
      await fx.addAcceptedOffer(applicationId);
      const withOffer = await listPortalApplications({
        workspaceId: fx.workspaceId,
        candidateId: appliedCandidateId,
        withStages: true,
      });
      expect(withOffer.find((application) => application.id === applicationId)?.offerShown).toBe(true);
      await expect(
        createApplication({
          workspaceId: fx.workspaceId,
          jobId: internalId,
          channel: "public_api",
          candidate: { kind: "existing", candidateId },
        }),
      ).resolves.toMatchObject({ ok: false, code: "jobNotOpen" });
    });
  },
);
