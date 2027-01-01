/**
 * What integrators can hear of and read: the events of the product reach the
 * webhooks that chose them, with ids and codes only, and the new reads keep to
 * the member behind the key.
 */
import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { generateApiKey, type ApiScope } from "@harly/api";
import {
  aiEvaluations,
  apiKeys,
  candidates,
  db,
  emailOutbox,
  importRuns,
  integrationHealth,
  tasks,
  webhookDeliveries,
  webhookEndpoints,
  workflowRuns,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => {},
}));
vi.mock("@/server/webhooks/dispatch", () => ({ dispatchDueWebhooks: vi.fn(async () => undefined) }));

import * as evaluationRoute from "@/app/api/v1/applications/[id]/evaluation/route";
import * as candidateRoute from "@/app/api/v1/candidates/[id]/route";
import * as importRoute from "@/app/api/v1/imports/[id]/route";
import * as importsRoute from "@/app/api/v1/imports/route";
import { dispatchWorkflowEventsFromOutbox } from "@/features/automations/dispatch";
import { actionStep, linearGraph, publishedWorkflow } from "@/features/automations/explain/testing.fixtures";
import { recordIntegrationFailure, recordIntegrationSuccess } from "@/features/integrations/health/repository";
import { notifyIntegrationProblems } from "@/features/integrations/health/notices";
import { requestFeedbackBulk } from "@/features/feedback/bulk-request";
import { resolveActorAccess } from "@/features/workspaces/actor-access";
import { announceDeliveryFailure, announceTaskDue } from "@/server/events/product-events";

const EVENTS = ["email.delivery_failed", "task.due", "feedback.requested", "integration.state_changed"] as const;

describe.skipIf(!runPipelineIntegration)("events and reads for integrators", () => {
  let fx: InterviewFixture;
  let other: InterviewFixture;
  let reviewer: string;

  const delivered = async (event: string) =>
    (
      await db
        .select({ payload: webhookDeliveries.payload })
        .from(webhookDeliveries)
        .where(and(eq(webhookDeliveries.workspaceId, fx.workspaceId), eq(webhookDeliveries.event, event)))
        .orderBy(webhookDeliveries.createdAt, webhookDeliveries.id)
    ).map((row) => (row.payload as { data: Record<string, unknown> }).data);

  async function call(
    route: { GET?: (request: Request, context?: unknown) => Promise<Response> },
    path: string,
    params: Record<string, string>,
    scopes: ApiScope[],
    as = fx,
  ) {
    const { raw, ...key } = generateApiKey({ type: "secret", environment: "test" });
    await db.insert(apiKeys).values({
      workspaceId: as.workspaceId,
      name: "gaps",
      ...key,
      scopes,
      createdById: as.userId,
    } as typeof apiKeys.$inferInsert);
    const response = await route.GET!(
      new Request(`https://example.test/api/v1${path}`, { headers: { authorization: `Bearer ${raw}` } }),
      { params: Promise.resolve(params) },
    );
    return { status: response.status, body: (await response.json()) as { data?: any } }; // eslint-disable-line @typescript-eslint/no-explicit-any
  }

  beforeAll(async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", process.env.BETTER_AUTH_SECRET ?? "gaps-test-secret-long-enough");
    fx = await createInterviewFixture();
    other = await createInterviewFixture();
    reviewer = await fx.addMember({ role: "admin" });
    await db.insert(webhookEndpoints).values({
      workspaceId: fx.workspaceId,
      url: "https://hooks.example.invalid/harly",
      secretCiphertext: "x",
      secretIv: "x",
      secretTag: "x",
      events: [...EVENTS],
    });
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    for (const fixture of [fx, other]) {
      if (!fixture) continue;
      await db.delete(workflowRuns).where(eq(workflowRuns.workspaceId, fixture.workspaceId));
      await fixture.cleanup();
    }
  });

  it("reports an undelivered email once a day, without the address, and starts one automation", async () => {
    const workflow = await publishedWorkflow(
      fx.workspaceId,
      fx.userId,
      linearGraph("email.delivery_failed", [actionStep("add_tag", { label: "unreachable" })]),
    );
    const queue = async () =>
      (
        await db
          .insert(emailOutbox)
          .values({
            workspaceId: fx.workspaceId,
            kind: "stage_change",
            payload: { to: "someone@example.test" },
            status: "failed",
            candidateId: fx.candidateId,
            applicationId: fx.applicationId,
          })
          .returning({ id: emailOutbox.id })
      )[0]!.id;
    const [first, second] = [await queue(), await queue()];
    await Promise.all(
      [first, second, first].map((outboxId) =>
        announceDeliveryFailure({ workspaceId: fx.workspaceId, outboxId, problem: "failed" }),
      ),
    );
    const sent = await delivered("email.delivery_failed");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "stage_change", problem: "failed", candidateId: fx.candidateId });
    expect(JSON.stringify(sent)).not.toContain("someone@");
    await dispatchWorkflowEventsFromOutbox();
    await vi.waitFor(async () => {
      expect(await db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, workflow))).toHaveLength(1);
    });
  });

  it("reports a due task once for its day", async () => {
    const [task] = await db
      .insert(tasks)
      .values({
        workspaceId: fx.workspaceId,
        kind: "follow_up",
        title: "Call them about the secret plan",
        ownerId: fx.userId,
        createdById: fx.userId,
        candidateId: fx.candidateId,
        applicationId: fx.applicationId,
        jobId: fx.jobId,
        dueDate: new Date("2027-01-05T00:00:00Z"),
      })
      .returning({ id: tasks.id });
    await announceTaskDue(fx.workspaceId, task!.id);
    await announceTaskDue(fx.workspaceId, task!.id);
    const sent = await delivered("task.due");
    expect(sent).toMatchObject([{ task: { id: task!.id, kind: "follow_up", dueDate: "2027-01-05" } }]);
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent)).not.toContain("secret plan");
  });

  it("reports a request for feedback without its note", async () => {
    const access = (await resolveActorAccess(fx.workspaceId, fx.userId))!;
    await requestFeedbackBulk(access, {
      applicationIds: [fx.applicationId],
      reviewerIds: [reviewer],
      note: "private words about them",
      requestKey: randomUUID(),
    });
    const sent = await delivered("feedback.requested");
    expect(sent).toMatchObject([{ application: { id: fx.applicationId }, reviewerIds: [reviewer] }]);
    expect(JSON.stringify(sent)).not.toContain("private words");
  });

  it("reports a broken integration once, and once more when it works again", async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await recordIntegrationFailure(fx.workspaceId, "slack", new Error("token xoxb-secret refused"), { kind: "auth" });
      await notifyIntegrationProblems(fx.workspaceId);
    }
    await recordIntegrationSuccess(fx.workspaceId, "slack");
    const sent = await delivered("integration.state_changed");
    expect(sent.map((data) => [data.from, data.to, data.reason])).toEqual([
      ["connected", "needs_reconnect", "auth"],
      ["failing", "connected", "recovered"],
    ]);
    expect(JSON.stringify(sent)).not.toContain("xoxb");
    await db.delete(integrationHealth).where(eq(integrationHealth.workspaceId, fx.workspaceId));
  });

  it("reads imports as counts, within the member's own", async () => {
    const [run] = await db
      .insert(importRuns)
      .values({
        workspaceId: fx.workspaceId,
        source: "csv",
        status: "completed",
        createdById: fx.userId,
        mapping: { jobId: fx.jobId },
        credentialsCiphertext: "sealed-secret",
        credentialsIv: "iv",
        credentialsTag: "tag",
        credentialsExpireAt: new Date("2027-01-01T00:00:00Z"),
      })
      .returning({ id: importRuns.id });
    const list = await call(importsRoute, "/imports", {}, ["activity:read"]);
    expect(list.body.data).toMatchObject([{ id: run!.id, source: "csv", status: "completed" }]);
    expect(JSON.stringify(list.body)).not.toContain("sealed-secret");
    expect((await call(importRoute, `/imports/${run!.id}`, { id: run!.id }, ["activity:read"])).status).toBe(200);
    expect((await call(importRoute, `/imports/${run!.id}`, { id: run!.id }, ["activity:read"], other)).status).toBe(404);
    expect((await call(importsRoute, "/imports", {}, ["candidates:read"])).status).toBe(403);
  });

  it("reads an evaluation as the screen shows it", async () => {
    await db.insert(aiEvaluations).values({
      workspaceId: fx.workspaceId,
      candidateId: fx.candidateId,
      applicationId: fx.applicationId,
      jobId: fx.jobId,
      provider: "test",
      modelId: "test",
      score: 72,
      recommendation: "maybe",
      summary: "Solid on the basics.",
    });
    const read = (as = fx) =>
      call(
        evaluationRoute,
        `/applications/${fx.applicationId}/evaluation`,
        { id: fx.applicationId },
        ["applications:read", "scorecards:read"],
        as,
      );
    expect((await read()).body.data).toMatchObject({ hidden: false, score: 72, summary: "Solid on the basics." });
    expect((await read(other)).status).toBe(404);
  });

  it("carries availability and consent on the candidate", async () => {
    await db
      .update(candidates)
      .set({ noticePeriod: "Two months" })
      .where(eq(candidates.id, fx.candidateId));
    const answer = await call(candidateRoute, `/candidates/${fx.candidateId}`, { id: fx.candidateId }, ["candidates:read"]);
    expect(answer.body.data).toMatchObject({ availability: { noticePeriod: "Two months" }, talentConsentExpiresAt: null });
  });
});

