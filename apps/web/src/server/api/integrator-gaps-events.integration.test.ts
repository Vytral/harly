/**
 * Each event that was only planned now reaches a webhook that chose it, carrying
 * ids and codes and none of the words people wrote.
 */
import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  candidates,
  db,
  documentRequests,
  webhookDeliveries,
  webhookEndpoints,
  workflowDefinitions,
  workflowRuns,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const portal = vi.hoisted(() => ({ session: null as null | { workspaceId: string; candidateId: string } }));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => ({ value: "portal-token" }) }),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => {},
}));
vi.mock("@/server/webhooks/dispatch", () => ({ dispatchDueWebhooks: vi.fn(async () => undefined) }));
vi.mock("@/lib/portal-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/portal-auth")>()),
  resolvePortalSession: async () => portal.session,
}));

import { dispatchWorkflowEvent } from "@/features/automations/dispatch";
import { recordExternalActionOutcome } from "@/features/automations/runtime/operational-policy";
import { runWorkflowV2 } from "@/features/automations/runtime/worker";
import { actionStep, linearGraph, publishedWorkflow } from "@/features/automations/explain/testing.fixtures";
import { onInboundCandidateMessage } from "@/features/candidate-messages/inbound";
import { mergeCandidates } from "@/features/candidates/merge";
import {
  createDocumentRequestsForWorkflow,
  reconcileDocumentRequestPackage,
} from "@/features/documents/requests-service";
import { updatePortalProfileAction } from "@/features/portal/profile-actions";
import { recoverWebhookDeliveries } from "@/server/webhooks/recover";

const EVENTS = [
  "candidate.merged",
  "candidate.message_received",
  "candidate.updated",
  "document_request.completed",
  "automation.run_failed",
  "automation.paused",
];

describe.skipIf(!runPipelineIntegration)("events that were planned", () => {
  let fx: InterviewFixture;

  const delivered = async (event: string) =>
    (
      await db
        .select({ payload: webhookDeliveries.payload })
        .from(webhookDeliveries)
        .where(and(eq(webhookDeliveries.workspaceId, fx.workspaceId), eq(webhookDeliveries.event, event)))
    ).map((row) => (row.payload as { data: Record<string, unknown> }).data);

  beforeAll(async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", process.env.BETTER_AUTH_SECRET ?? "gaps-test-secret-long-enough");
    fx = await createInterviewFixture();
    await db.insert(webhookEndpoints).values({
      workspaceId: fx.workspaceId,
      url: "https://hooks.example.invalid/harly",
      secretCiphertext: "x",
      secretIv: "x",
      secretTag: "x",
      events: EVENTS,
    });
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (!fx) return;
    await db.delete(workflowRuns).where(eq(workflowRuns.workspaceId, fx.workspaceId));
    await fx.cleanup();
  });

  it("sends one candidate.updated for one save of the portal profile", async () => {
    portal.session = { workspaceId: fx.workspaceId, candidateId: fx.candidateId };
    const saved = await updatePortalProfileAction({
      firstName: "Portal",
      lastName: "Person",
      phone: null,
      location: null,
      linkedinUrl: null,
      githubUrl: null,
      websiteUrl: null,
      headline: "What they wrote",
    } as never);
    expect(saved).toEqual({ ok: true });
    const sent = await delivered("candidate.updated");
    expect(sent).toMatchObject([{ candidate: { id: fx.candidateId } }]);
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent)).not.toContain("What they wrote");
  });

  it("sends a candidate message, and not an automatic reply", async () => {
    const receive = (automatic: boolean) => {
      const messageId = randomUUID();
      return db
        .transaction((tx) =>
          onInboundCandidateMessage(
            {
              workspaceId: fx.workspaceId,
              candidateId: fx.candidateId,
              threadId: randomUUID(),
              messageId,
              channel: "portal",
              automatic,
            },
            tx,
          ),
        )
        .then(() => messageId);
    };
    const written = await receive(false);
    await receive(true);
    await recoverWebhookDeliveries({ graceMs: 0, now: new Date(Date.now() + 1000) });
    expect(await delivered("candidate.message_received")).toMatchObject([{ messageId: written }]);
    expect(await delivered("candidate.message_received")).toHaveLength(1);
  });

  it("sends a completed document request once", async () => {
    const made = await createDocumentRequestsForWorkflow({
      workspaceId: fx.workspaceId,
      actorUserId: fx.userId,
      applicationId: fx.applicationId,
      items: [{ title: "Work permit" }],
      effectKey: randomUUID(),
    } as never);
    expect(made.ok).toBe(true);
    const packageId = (made as { packageId: string }).packageId;
    await db
      .update(documentRequests)
      .set({ status: "waived" })
      .where(eq(documentRequests.packageId, packageId));
    for (let again = 0; again < 2; again += 1) {
      await db.transaction((tx) => reconcileDocumentRequestPackage(tx, { workspaceId: fx.workspaceId, packageId }));
    }
    await recoverWebhookDeliveries({ graceMs: 0, now: new Date(Date.now() + 1000) });
    const sent = await delivered("document_request.completed");
    expect(sent).toMatchObject([{ packageId, candidate: { id: fx.candidateId } }]);
    expect(sent).toHaveLength(1);
  });

  it("sends a failed run", { timeout: 30_000 }, async () => {
    const workflowId = await publishedWorkflow(
      fx.workspaceId,
      fx.userId,
      // A stage that does not exist: the step fails for good.
      linearGraph("application.hired", [actionStep("move_stage", { stageId: randomUUID() })]),
    );
    await db
      .update(workflowDefinitions)
      .set({ circuitBreakerThreshold: 1 })
      .where(eq(workflowDefinitions.id, workflowId));
    await dispatchWorkflowEvent(fx.workspaceId, "application.hired", {
      application: { id: fx.applicationId },
      candidate: { id: fx.candidateId },
    });
    const [run] = await db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, workflowId));
    expect(await runWorkflowV2(run!.id)).toMatchObject({ status: "failed" });
    await recoverWebhookDeliveries({ graceMs: 0, now: new Date(Date.now() + 1000) });
    expect(await delivered("automation.run_failed")).toMatchObject([{ workflowId, runId: run!.id, errorCode: "failed" }]);
    expect(await delivered("automation.run_failed")).toHaveLength(1);
  });

  it("says once that an automation is held back, when its circuit opens", async () => {
    const workflowId = await publishedWorkflow(
      fx.workspaceId,
      fx.userId,
      linearGraph("application.hired", [actionStep("add_tag", { label: "x" })]),
    );
    await db.update(workflowDefinitions).set({ circuitBreakerThreshold: 2 }).where(eq(workflowDefinitions.id, workflowId));
    for (let failure = 0; failure < 4; failure += 1) {
      await recordExternalActionOutcome({ workspaceId: fx.workspaceId, workflowId, outcome: "failed" });
    }
    await recoverWebhookDeliveries({ graceMs: 0, now: new Date(Date.now() + 1000) });
    const sent = await delivered("automation.paused");
    expect(sent).toMatchObject([{ workflowId, errorCode: "circuit_open" }]);
    expect(sent).toHaveLength(1);
  });

  it("sends a merge", async () => {
    const [duplicate] = await db
      .insert(candidates)
      .values({ workspaceId: fx.workspaceId, firstName: "Same", lastName: "Person", email: `${randomUUID()}@example.test` })
      .returning({ id: candidates.id });
    await mergeCandidates({
      workspaceId: fx.workspaceId,
      actorUserId: fx.userId,
      survivorId: fx.candidateId,
      duplicateId: duplicate!.id,
    });
    expect(await delivered("candidate.merged")).toMatchObject([
      { candidate: { id: fx.candidateId }, mergedCandidateId: duplicate!.id },
    ]);
  });
});
