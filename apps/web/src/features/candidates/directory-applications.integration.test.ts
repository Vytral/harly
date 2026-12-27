import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { applications, candidates, db, jobs } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "" }));

vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: ctx.workspaceId, name: "Fixture", slug: "fixture" },
    user: { id: ctx.userId, email: "fixture@example.test", name: "Fixture", image: null },
    membership: { id: "member", role: "owner" },
    role: "owner",
    roleKey: "owner",
    session: {},
  })),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));

import { listCandidateDirectory } from "./data";
import { getDirectoryNeighbours } from "./queue-neighbors";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { getPipelineData, getPipelineSummary } from "@/features/pipeline/data";

describe.skipIf(!runPipelineIntegration)(
  "candidate directory: filters match any application (database)",
  () => {
    let fx: PipelineFixture;
    let candidateId: string;
    let screeningApplicationId: string;
    let rejectedApplicationId: string;
    let screeningJobTitle: string;
    let rejectedJobTitle: string;
    let secondJob: Awaited<ReturnType<PipelineFixture["addJob"]>>;

    beforeAll(async () => {
      fx = await createPipelineFixture();
      ctx.workspaceId = fx.workspaceId;
      ctx.userId = fx.userId;
      secondJob = await fx.addJob();

      const first = await fx.addApplication({ stageId: fx.stages.screening!.id });
      candidateId = first.candidateId;
      screeningApplicationId = first.applicationId;
      await db
        .update(candidates)
        .set({ firstName: "Ada", lastName: "Lovelace" })
        .where(eq(candidates.id, candidateId));
      // Older application on another job that ended in a rejection.
      const [rejected] = await db
        .insert(applications)
        .values({
          workspaceId: fx.workspaceId,
          candidateId,
          jobId: secondJob.jobId,
          currentStageId: secondJob.stages.rejected!.id,
          status: "rejected",
          source: "referral",
          appliedAt: new Date("2020-01-01T00:00:00Z"),
        })
        .returning({ id: applications.id });
      rejectedApplicationId = rejected.id;

      const titles = await db
        .select({ id: jobs.id, title: jobs.title })
        .from(jobs)
        .where(eq(jobs.workspaceId, fx.workspaceId));
      screeningJobTitle = titles.find((job) => job.id === fx.jobId)!.title;
      rejectedJobTitle = titles.find((job) => job.id === secondJob.jobId)!.title;
    });

    afterAll(async () => {
      await fx?.cleanup();
    });

    it("lists a candidate once, standing for the latest application, with every option", async () => {
      const page = await listCandidateDirectory({});
      expect(page.total).toBe(1);
      const row = page.rows[0];
      expect(row.latestApplication?.applicationId).toBe(screeningApplicationId);
      expect(row.applicationCount).toBe(2);
      expect(row.applications.map((option) => option.applicationId)).toEqual([
        screeningApplicationId,
        rejectedApplicationId,
      ]);
    });

    it("matches a status held by an older application and acts on that application", async () => {
      const page = await listCandidateDirectory({ status: "rejected" });
      expect(page.total).toBe(1);
      expect(page.rows[0].latestApplication?.applicationId).toBe(rejectedApplicationId);
      expect(page.rows[0].latestApplication?.status).toBe("rejected");
      expect(page.rows[0].applications.map((option) => option.applicationId)).toEqual([
        rejectedApplicationId,
      ]);
    });

    it("matches job, stage and source against any application, together", async () => {
      expect((await listCandidateDirectory({ role: rejectedJobTitle })).rows[0].latestApplication?.applicationId).toBe(
        rejectedApplicationId,
      );
      expect((await listCandidateDirectory({ role: screeningJobTitle })).rows[0].latestApplication?.applicationId).toBe(
        screeningApplicationId,
      );
      expect((await listCandidateDirectory({ stage: "Screening" })).rows[0].latestApplication?.applicationId).toBe(
        screeningApplicationId,
      );
      expect((await listCandidateDirectory({ source: "referral" })).rows[0].latestApplication?.applicationId).toBe(
        rejectedApplicationId,
      );
      // Both conditions must hold on the same application.
      expect((await listCandidateDirectory({ role: screeningJobTitle, status: "rejected" })).total).toBe(0);
      expect((await listCandidateDirectory({ status: "hired" })).total).toBe(0);
    });

    it("finds a person by first and last name in any order", async () => {
      expect((await listCandidateDirectory({ query: "Ada Lovelace" })).total).toBe(1);
      expect((await listCandidateDirectory({ query: "lovelace ada" })).total).toBe(1);
      expect((await listCandidateDirectory({ query: "Ada Byron" })).total).toBe(0);
      expect((await listCandidateDirectory({ query: rejectedJobTitle })).total).toBe(1);
    });

    it("keeps the candidate page's previous/next in step with the filtered list", async () => {
      const actor = await resolveSearchActor();
      const rejected = await getDirectoryNeighbours(actor, { status: "rejected" }, candidateId);
      expect(rejected.total).toBe(1);
      expect(rejected.position).toBe(1);
      const hired = await getDirectoryNeighbours(actor, { status: "hired" }, candidateId);
      expect(hired.total).toBe(0);
      const byName = await getDirectoryNeighbours(actor, { q: "Lovelace Ada" }, candidateId);
      expect(byName.total).toBe(1);
    });

    it("exports every match in one read, with several values per filter", async () => {
      const filter = { status: ["active" as const, "rejected" as const], stage: ["Screening", "Rejected"] };
      const all = await listCandidateDirectory({ filter, exportAll: 100 });
      expect(all.total).toBe(1);
      expect(all.rows.map((row) => row.id)).toEqual([candidateId]);
      // Above the limit nothing is returned, only how many there are.
      const tooMany = await listCandidateDirectory({ exportAll: 0 });
      expect(tooMany).toMatchObject({ rows: [], total: 1 });
    });

    it("drops a trashed candidate from the directory, the board and its summary", async () => {
      const before = await getPipelineData(fx.jobId);
      expect(before.kind === "ready" && before.applications.length).toBe(1);
      await db
        .update(candidates)
        .set({ deletedAt: new Date() })
        .where(eq(candidates.id, candidateId));
      try {
        expect((await listCandidateDirectory({})).total).toBe(0);
        const after = await getPipelineData(fx.jobId);
        expect(after.kind === "ready" && after.applications.length).toBe(0);
        expect(await getPipelineSummary(fx.jobId)).toBeNull();
      } finally {
        await db
          .update(candidates)
          .set({ deletedAt: null })
          .where(eq(candidates.id, candidateId));
      }
    });
  },
);
