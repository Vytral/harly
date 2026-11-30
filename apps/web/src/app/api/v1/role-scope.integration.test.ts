import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import { generateApiKey } from "@harly/api";
import {
  apiKeys,
  auditLogs,
  candidates,
  customRoles,
  db,
  interviews,
  jobHiringTeam,
  member,
  offers,
  tasks,
  user,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

import * as activityRoute from "./activity-events/route";
import * as applicationRoute from "./applications/[id]/route";
import * as applicationRejectRoute from "./applications/[id]/reject/route";
import * as applicationMoveRoute from "./applications/[id]/move/route";
import * as applicationsBulkRoute from "./applications/bulk/route";
import * as applicationsRoute from "./applications/route";
import * as candidateRoute from "./candidates/[id]/route";
import * as candidateNotesRoute from "./candidates/[id]/notes/route";
import * as candidatesRoute from "./candidates/route";
import * as interviewRoute from "./interviews/[id]/route";
import * as interviewsRoute from "./interviews/route";
import * as jobRoute from "./jobs/[id]/route";
import * as jobStagesRoute from "./jobs/[id]/stages/route";
import * as jobsRoute from "./jobs/route";
import * as offerRoute from "./offers/[id]/route";
import * as offersRoute from "./offers/route";
import * as poolRoute from "./pool-entries/route";
import * as taskRoute from "./tasks/[id]/route";
import * as tasksRoute from "./tasks/route";

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => undefined,
}));
vi.mock("@/server/webhooks/emit", () => ({
  emitWebhookEvent: vi.fn(async () => undefined),
  webhookOptionsAfterPersist: () => ({}),
}));

const ALL_SCOPES = [
  "jobs:read",
  "jobs:write",
  "stages:read",
  "stages:write",
  "candidates:read",
  "candidates:write",
  "candidates:delete",
  "notes:read",
  "notes:write",
  "applications:read",
  "applications:write",
  "applications:reject",
  "applications:hire",
  "interviews:read",
  "interviews:write",
  "offers:read",
  "offers:write",
  "tasks:read",
  "tasks:write",
  "pool:read",
  "pool:write",
  "activity:read",
];

const SCOPED_ROLE = "scoped_recruiter";

function request(
  key: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
) {
  return new Request(`https://example.test${path}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

const params = <T extends Record<string, string>>(value: T) => ({
  params: Promise.resolve(value),
});

async function ids(response: Response): Promise<string[]> {
  const body = (await response.json()) as { data: { id: string }[] };
  return body.data.map((row) => row.id).sort();
}

describe.skipIf(!runPipelineIntegration)(
  "REST v1 applies the key creator's role scope",
  () => {
    let fx: PipelineFixture;
    const ownerId = `scope-owner-${randomUUID().slice(0, 8)}`;
    let scopedKey: string;
    let ownerKey: string;
    let noDeleteKey: string;

    // Job A is assigned to the scoped recruiter; job B is not.
    let jobA: string;
    let jobB: string;
    let appA: string;
    let appB: string;
    let candA: string;
    let candB: string;
    let interviewA: string;
    let interviewB: string;
    let offerA: string;
    let offerB: string;
    let taskB: string;
    let taskOwn: string;
    let stageB: string;

    async function mintKey(createdById: string, scopes: string[]) {
      const generated = generateApiKey({ type: "secret", environment: "test" });
      await db.insert(apiKeys).values({
        workspaceId: fx.workspaceId,
        name: "scope test",
        type: "secret",
        environment: "test",
        prefix: generated.prefix,
        last4: generated.last4,
        hashedKey: generated.hashedKey,
        scopes,
        createdById,
      });
      return generated.raw;
    }

    beforeAll(async () => {
      fx = await createPipelineFixture();
      await db.insert(user).values({
        id: ownerId,
        name: "Scope Owner",
        email: `${ownerId}@example.test`,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      await db.insert(member).values([
        {
          id: `m-${randomUUID()}`,
          organizationId: fx.workspaceId,
          userId: ownerId,
          role: "owner",
          createdAt: new Date(),
        },
        {
          id: `m-${randomUUID()}`,
          organizationId: fx.workspaceId,
          userId: fx.userId,
          role: SCOPED_ROLE,
          createdAt: new Date(),
        },
      ]);
      await db.insert(customRoles).values({
        workspaceId: fx.workspaceId,
        key: SCOPED_ROLE,
        name: "Scoped recruiter",
        permissions: [
          "jobs:view",
          "jobs:edit",
          "jobs:create",
          "candidates:view",
          "candidates:edit",
          "candidates:move",
          "candidates:reject",
          "candidates:delete",
          "collab:write",
          "interviews:manage",
          "interviews:feedback",
          "offers:manage",
          "tasks:read",
          "tasks:write",
        ],
        scope: { jobAccess: "assigned", departments: [], regions: [] },
      });

      jobA = fx.jobId;
      jobB = (await fx.addJob()).jobId;
      await db.insert(jobHiringTeam).values({
        workspaceId: fx.workspaceId,
        jobId: jobA,
        userId: fx.userId,
        role: "recruiter",
      });

      const a = await fx.addApplication({ stageId: fx.stages.applied!.id });
      appA = a.applicationId;
      candA = a.candidateId;
      const bJob = await db.query.jobStages.findFirst({
        where: (stage, { eq: equals, and: both }) =>
          both(equals(stage.jobId, jobB), equals(stage.kind, "applied")),
      });
      stageB = bJob!.id;
      const b = await fx.addApplication({ stageId: stageB, jobId: jobB });
      appB = b.applicationId;
      candB = b.candidateId;

      const interviewRow = (applicationId: string, jobId: string, candidateId: string) => ({
        workspaceId: fx.workspaceId,
        applicationId,
        jobId,
        candidateId,
        scheduledAt: new Date(Date.now() + 86_400_000),
      });
      [{ id: interviewA }] = await db
        .insert(interviews)
        .values(interviewRow(appA, jobA, candA))
        .returning({ id: interviews.id });
      [{ id: interviewB }] = await db
        .insert(interviews)
        .values(interviewRow(appB, jobB, candB))
        .returning({ id: interviews.id });

      const offerRow = (applicationId: string, jobId: string, candidateId: string) => ({
        workspaceId: fx.workspaceId,
        applicationId,
        jobId,
        candidateId,
        title: "Offer",
        createdById: ownerId,
      });
      [{ id: offerA }] = await db
        .insert(offers)
        .values(offerRow(appA, jobA, candA))
        .returning({ id: offers.id });
      [{ id: offerB }] = await db
        .insert(offers)
        .values(offerRow(appB, jobB, candB))
        .returning({ id: offers.id });

      [{ id: taskB }] = await db
        .insert(tasks)
        .values({
          workspaceId: fx.workspaceId,
          title: "Task on job B",
          ownerId,
          createdById: ownerId,
          jobId: jobB,
        })
        .returning({ id: tasks.id });
      [{ id: taskOwn }] = await db
        .insert(tasks)
        .values({
          workspaceId: fx.workspaceId,
          title: "Own task",
          ownerId: fx.userId,
          createdById: fx.userId,
        })
        .returning({ id: tasks.id });

      scopedKey = await mintKey(fx.userId, ALL_SCOPES);
      ownerKey = await mintKey(ownerId, ALL_SCOPES);
      noDeleteKey = await mintKey(
        fx.userId,
        ALL_SCOPES.filter((scope) => scope !== "candidates:delete"),
      );
    });

    afterAll(async () => {
      await fx?.cleanup();
      await db.delete(user).where(eq(user.id, ownerId));
    });

    it("lists only the records inside the creator's scope, and everything for an owner", async () => {
      expect(await ids(await jobsRoute.GET(request(scopedKey, "/api/v1/jobs")))).toEqual([jobA]);
      expect(await ids(await jobsRoute.GET(request(ownerKey, "/api/v1/jobs")))).toEqual(
        [jobA, jobB].sort(),
      );
      expect(
        await ids(await applicationsRoute.GET(request(scopedKey, "/api/v1/applications"))),
      ).toEqual([appA]);
      expect(
        await ids(await applicationsRoute.GET(request(ownerKey, "/api/v1/applications"))),
      ).toEqual([appA, appB].sort());
      expect(
        await ids(await candidatesRoute.GET(request(scopedKey, "/api/v1/candidates"))),
      ).toEqual([candA]);
      expect(
        await ids(await interviewsRoute.GET(request(scopedKey, "/api/v1/interviews"))),
      ).toEqual([interviewA]);
      expect(await ids(await offersRoute.GET(request(scopedKey, "/api/v1/offers")))).toEqual([
        offerA,
      ]);
      expect(await ids(await tasksRoute.GET(request(scopedKey, "/api/v1/tasks")))).toEqual([
        taskOwn,
      ]);
      expect(await ids(await tasksRoute.GET(request(ownerKey, "/api/v1/tasks")))).toEqual(
        [taskB, taskOwn].sort(),
      );
    });

    it("filters by an out-of-scope job to an empty list instead of leaking it", async () => {
      const response = await applicationsRoute.GET(
        request(scopedKey, `/api/v1/applications?jobId=${jobB}`),
      );
      expect(response.status).toBe(200);
      expect(await ids(response)).toEqual([]);
    });

    it("answers 404, not 403, when reading an out-of-scope record by id", async () => {
      const cases: Array<[string, () => Promise<Response>]> = [
        ["job", () => jobRoute.GET(request(scopedKey, `/api/v1/jobs/${jobB}`), params({ id: jobB }))],
        [
          "job stages",
          () =>
            jobStagesRoute.GET(
              request(scopedKey, `/api/v1/jobs/${jobB}/stages`),
              params({ id: jobB }),
            ),
        ],
        [
          "application",
          () =>
            applicationRoute.GET(
              request(scopedKey, `/api/v1/applications/${appB}`),
              params({ id: appB }),
            ),
        ],
        [
          "candidate",
          () =>
            candidateRoute.GET(
              request(scopedKey, `/api/v1/candidates/${candB}`),
              params({ id: candB }),
            ),
        ],
        [
          "candidate notes",
          () =>
            candidateNotesRoute.GET(
              request(scopedKey, `/api/v1/candidates/${candB}/notes`),
              params({ id: candB }),
            ),
        ],
        [
          "interview",
          () =>
            interviewRoute.GET(
              request(scopedKey, `/api/v1/interviews/${interviewB}`),
              params({ id: interviewB }),
            ),
        ],
        [
          "offer",
          () =>
            offerRoute.GET(
              request(scopedKey, `/api/v1/offers/${offerB}`),
              params({ id: offerB }),
            ),
        ],
        [
          "task",
          () =>
            taskRoute.GET(request(scopedKey, `/api/v1/tasks/${taskB}`), params({ id: taskB })),
        ],
      ];
      for (const [name, run] of cases) {
        const response = await run();
        expect(response.status, name).toBe(404);
      }
      // The same records are readable inside the scope and by an owner.
      expect(
        (
          await applicationRoute.GET(
            request(ownerKey, `/api/v1/applications/${appB}`),
            params({ id: appB }),
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await jobRoute.GET(request(scopedKey, `/api/v1/jobs/${jobA}`), params({ id: jobA }))
        ).status,
      ).toBe(200);
    });

    it("refuses writes to out-of-scope records with 404 and changes nothing", async () => {
      const patchJob = await jobRoute.PATCH(
        request(scopedKey, `/api/v1/jobs/${jobB}`, { method: "PATCH", body: { title: "Hacked" } }),
        params({ id: jobB }),
      );
      expect(patchJob.status).toBe(404);

      const reject = await applicationRejectRoute.POST(
        request(scopedKey, `/api/v1/applications/${appB}/reject`, { method: "POST", body: {} }),
        params({ id: appB }),
      );
      expect(reject.status).toBe(404);

      const move = await applicationMoveRoute.POST(
        request(scopedKey, `/api/v1/applications/${appB}/move`, {
          method: "POST",
          body: { toStageId: stageB },
        }),
        params({ id: appB }),
      );
      expect(move.status).toBe(404);

      const patchCandidate = await candidateRoute.PATCH(
        request(scopedKey, `/api/v1/candidates/${candB}`, {
          method: "PATCH",
          body: { firstName: "Hacked" },
        }),
        params({ id: candB }),
      );
      expect(patchCandidate.status).toBe(404);

      const note = await candidateNotesRoute.POST(
        request(scopedKey, `/api/v1/candidates/${candB}/notes`, {
          method: "POST",
          body: { body: "hello" },
        }),
        params({ id: candB }),
      );
      expect(note.status).toBe(404);

      const createOffer = await offersRoute.POST(
        request(scopedKey, "/api/v1/offers", {
          method: "POST",
          body: {
            applicationId: appB,
            title: "Offer",
            salaryAmount: null,
            currency: null,
            salaryPeriod: null,
            equity: null,
            startDate: null,
            expiresAt: null,
            notes: null,
          },
        }),
      );
      expect(createOffer.status).toBe(404);

      const createInterview = await interviewsRoute.POST(
        request(scopedKey, "/api/v1/interviews", {
          method: "POST",
          body: {
            applicationId: appB,
            candidateId: candB,
            type: "screening",
            mode: "video",
            scheduledAt: new Date(Date.now() + 86_400_000).toISOString(),
          },
        }),
      );
      expect(createInterview.status).toBe(404);

      const createApplication = await applicationsRoute.POST(
        request(scopedKey, "/api/v1/applications", {
          method: "POST",
          body: { jobId: jobB, candidateId: candA },
        }),
      );
      expect(createApplication.status).toBe(404);

      const createPool = await poolRoute.POST(
        request(scopedKey, "/api/v1/pool-entries", {
          method: "POST",
          body: { candidateId: candB },
        }),
      );
      expect(createPool.status).toBe(404);

      const [job] = await db.query.jobs.findMany({
        where: (row, { eq: equals }) => equals(row.id, jobB),
      });
      expect(job?.title).not.toBe("Hacked");
      const [candidate] = await db.select().from(candidates).where(eq(candidates.id, candB));
      expect(candidate?.firstName).not.toBe("Hacked");
    });

    it("reports an out-of-scope candidate as failed in a bulk request without failing the batch", async () => {
      const response = await applicationsBulkRoute.POST(
        request(scopedKey, "/api/v1/applications/bulk", {
          method: "POST",
          body: { jobId: jobA, candidateIds: [candB] },
        }),
      );
      const body = (await response.json()) as {
        data: { items: { outcome: string }[]; summary: { failed: number } };
      };
      expect(body.data.items[0]?.outcome).toBe("failed");
      expect(body.data.summary.failed).toBe(1);
    });

    it("keeps a candidate the key created visible to the same key", async () => {
      const created = await candidatesRoute.POST(
        request(scopedKey, "/api/v1/candidates", {
          method: "POST",
          body: { firstName: "New", lastName: "Person", email: `new-${randomUUID()}@example.test` },
        }),
      );
      expect(created.status).toBe(201);
      const { data } = (await created.json()) as { data: { id: string } };
      const read = await candidateRoute.GET(
        request(scopedKey, `/api/v1/candidates/${data.id}`),
        params({ id: data.id }),
      );
      expect(read.status).toBe(200);
      // Another restricted creator would not see it, but the owner does.
      const asOwner = await candidateRoute.GET(
        request(ownerKey, `/api/v1/candidates/${data.id}`),
        params({ id: data.id }),
      );
      expect(asOwner.status).toBe(200);
    });

    it("refuses workspace-wide data to a creator limited to assigned jobs", async () => {
      expect((await activityRoute.GET(request(scopedKey, "/api/v1/activity-events"))).status).toBe(403);
      expect((await activityRoute.GET(request(ownerKey, "/api/v1/activity-events"))).status).toBe(200);
    });

    it("stops a key when its creator loses the permission behind a scope", async () => {
      await db
        .update(customRoles)
        .set({ permissions: ["jobs:view", "candidates:view"] })
        .where(and(eq(customRoles.workspaceId, fx.workspaceId), eq(customRoles.key, SCOPED_ROLE)));
      try {
        const response = await jobRoute.PATCH(
          request(scopedKey, `/api/v1/jobs/${jobA}`, { method: "PATCH", body: { title: "Edited" } }),
          params({ id: jobA }),
        );
        expect(response.status).toBe(403);
        expect(await jobsRoute.GET(request(scopedKey, "/api/v1/jobs"))).toMatchObject({
          status: 200,
        });
      } finally {
        await db
          .update(customRoles)
          .set({
            permissions: [
              "jobs:view",
              "jobs:edit",
              "jobs:create",
              "candidates:view",
              "candidates:edit",
              "candidates:move",
              "candidates:reject",
              "candidates:delete",
              "collab:write",
              "interviews:manage",
              "interviews:feedback",
              "offers:manage",
              "tasks:read",
              "tasks:write",
            ],
          })
          .where(and(eq(customRoles.workspaceId, fx.workspaceId), eq(customRoles.key, SCOPED_ROLE)));
      }
    });

    it("needs the candidates:delete scope to delete, and records one trashed audit action", async () => {
      const denied = await candidateRoute.DELETE(
        request(noDeleteKey, `/api/v1/candidates/${candA}`, { method: "DELETE" }),
        params({ id: candA }),
      );
      expect(denied.status).toBe(403);
      expect(JSON.stringify(await denied.json())).toContain("candidates:delete");

      const outOfScope = await candidateRoute.DELETE(
        request(scopedKey, `/api/v1/candidates/${candB}`, { method: "DELETE" }),
        params({ id: candB }),
      );
      expect(outOfScope.status).toBe(404);

      const deleted = await candidateRoute.DELETE(
        request(scopedKey, `/api/v1/candidates/${candA}`, { method: "DELETE" }),
        params({ id: candA }),
      );
      expect(deleted.status).toBe(200);
      const audit = await db
        .select({ action: auditLogs.action, actorId: auditLogs.actorId })
        .from(auditLogs)
        .where(and(eq(auditLogs.resourceId, candA), eq(auditLogs.workspaceId, fx.workspaceId)));
      expect(audit).toEqual([{ action: "candidate.trashed", actorId: fx.userId }]);
    });

    it("rejects a key once its creator is no longer an active member", async () => {
      await db
        .update(member)
        .set({ status: "suspended" })
        .where(and(eq(member.organizationId, fx.workspaceId), eq(member.userId, fx.userId)));
      const response = await jobsRoute.GET(request(scopedKey, "/api/v1/jobs"));
      expect(response.status).toBe(401);
    });
  },
);
