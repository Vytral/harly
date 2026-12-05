import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import {
  applicationStageHistory,
  applications,
  activityEvents,
  candidates,
  db,
  domainEventOutbox,
  jobStages,
  offers,
  signatureEnvelopes,
  signatureRecipients,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const webhookMock = vi.hoisted(() => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/webhooks/emit", () => webhookMock);
const esignMock = vi.hoisted(() => ({ archiveSubmissionIdempotent: vi.fn<(ctx: unknown, id: string) => Promise<boolean>>(async () => true) }));
vi.mock("@/lib/esign/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/esign/client")>()),
  freshEsignContext: vi.fn(async () => ({})),
  archiveSubmissionIdempotent: esignMock.archiveSubmissionIdempotent,
}));
vi.mock("@/lib/email/outbox-processor", () => ({
  enqueueEmailOutbox: vi.fn(async () => "outbox-id"),
  processEmailOutbox: vi.fn(async () => ({ processed: 0, sent: 0, failed: 0 })),
}));

import { applyTransitionInTx, finishTransitionEffects } from "@/features/applications/transitions";

describe.skipIf(!runPipelineIntegration)("a hire withdraws the candidate's other applications", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(() => {
    webhookMock.emitWebhookEvent.mockClear();
    esignMock.archiveSubmissionIdempotent.mockClear();
    esignMock.archiveSubmissionIdempotent.mockResolvedValue(true);
  });

  async function setup() {
    const [candidate] = await db
      .insert(candidates)
      .values({
        workspaceId: fx.workspaceId,
        firstName: "Sibling",
        lastName: crypto.randomUUID().slice(0, 6),
        email: `sibling-${crypto.randomUUID()}@example.test`,
      })
      .returning({ id: candidates.id });
    const hiredJob = await fx.addJob();
    const otherJob = await fx.addJob();
    const [hired] = await db
      .insert(applications)
      .values({
        workspaceId: fx.workspaceId,
        candidateId: candidate.id,
        jobId: hiredJob.jobId,
        currentStageId: hiredJob.stages.offer!.id,
      })
      .returning({ id: applications.id });
    const [sibling] = await db
      .insert(applications)
      .values({
        workspaceId: fx.workspaceId,
        candidateId: candidate.id,
        jobId: otherJob.jobId,
        currentStageId: otherJob.stages.interview!.id,
      })
      .returning({ id: applications.id });
    // Hiring needs an accepted offer on the hired application.
    await fx.addAcceptedOffer(hired.id);
    return { candidateId: candidate.id, hiredId: hired.id, siblingId: sibling.id, otherJob };
  }

  it("places each sibling in its job's withdrawn stage with history and an outcome event", async () => {
    const { hiredId, siblingId, otherJob } = await setup();

    await db.transaction((tx) =>
      applyTransitionInTx(tx, { workspaceId: fx.workspaceId, applicationId: hiredId, actorUserId: fx.userId, transition: { kind: "hire" } }),
    );

    const [sibling] = await db
      .select({ status: applications.status, stageId: applications.currentStageId })
      .from(applications)
      .where(eq(applications.id, siblingId));
    expect(sibling.status).toBe("withdrawn");

    const [stage] = await db
      .select({ kind: jobStages.kind, name: jobStages.name })
      .from(jobStages)
      .where(eq(jobStages.id, sibling.stageId));
    expect(stage.kind).toBe("withdrawn");
    expect(stage.name).toBe("Withdrawn");
    expect(sibling.stageId).not.toBe(otherJob.stages.interview!.id);

    const history = await db
      .select()
      .from(applicationStageHistory)
      .where(eq(applicationStageHistory.applicationId, siblingId));
    expect(history.some((row) => row.fromStageId === otherJob.stages.interview!.id && row.toStageId === sibling.stageId)).toBe(true);

    const outbox = await db
      .select({ eventName: domainEventOutbox.eventName })
      .from(domainEventOutbox)
      .where(
        and(
          eq(domainEventOutbox.aggregateId, siblingId),
          eq(domainEventOutbox.eventName, "application.stage_changed"),
        ),
      );
    expect(outbox).toHaveLength(1);

    expect(webhookMock.emitWebhookEvent).not.toHaveBeenCalled();
    const activity = await db
      .select({ type: activityEvents.type })
      .from(activityEvents)
      .where(and(eq(activityEvents.entityId, siblingId), eq(activityEvents.type, "application.withdrawn")));
    expect(activity).toHaveLength(1);
    // The sibling is a consequence of the hire: no actor, and it names why.
    const [withdrawn] = await db
      .select({ actorId: activityEvents.actorId, metadata: activityEvents.metadata })
      .from(activityEvents)
      .where(and(eq(activityEvents.entityId, siblingId), eq(activityEvents.type, "application.withdrawn")));
    expect(withdrawn.actorId).toBeNull();
    expect(withdrawn.metadata).toMatchObject({
      reason: "hired_for_another_role",
      hiredApplicationId: hiredId,
    });
    const [moved] = await db
      .select({ movedById: applicationStageHistory.movedById })
      .from(applicationStageHistory)
      .where(eq(applicationStageHistory.applicationId, siblingId));
    expect(moved.movedById).toBeNull();
  });

  it("publishes a webhook for each sibling only after the hire commits", async () => {
    const { hiredId, siblingId } = await setup();
    const hire = await db.transaction((tx) =>
      applyTransitionInTx(tx, { workspaceId: fx.workspaceId, applicationId: hiredId, actorUserId: fx.userId, transition: { kind: "hire" } }),
    );
    expect(webhookMock.emitWebhookEvent).not.toHaveBeenCalled();

    await finishTransitionEffects({
      workspaceId: fx.workspaceId,
      actorUserId: fx.userId,
      effects: [hire.effects],
    });
    const allCalls = webhookMock.emitWebhookEvent.mock.calls as unknown as Array<
      [string, string, { application: { id: string; status: string; jobId: string }; toStageId?: string; eventId: string }, { skipDomainEvent: boolean; eventId: string }]
    >;
    // The hired application's own events come with it; the sibling's follow.
    const calls = allCalls.filter((call) => call[2].application?.id === siblingId);
    expect(calls.map((call) => call[1])).toEqual([
      "application.stage_changed",
      "application.status_changed",
      "application.withdrawn",
    ]);
    for (const [, , data, options] of calls) {
      expect(data.application.id).toBe(siblingId);
      expect(data.application.status).toBe("withdrawn");
      expect(options.skipDomainEvent).toBe(true);
      expect(options.eventId).toBe(data.eventId);
    }
    const [sibling] = await db
      .select({ stageId: applications.currentStageId })
      .from(applications)
      .where(eq(applications.id, siblingId));
    expect(calls[0]![2].toStageId).toBe(sibling!.stageId);
  });

  it("closes the sibling's open offers: withdrawn, envelope voided, recipients and document reset, e-sign revoked after commit", async () => {
    const { candidateId, hiredId, siblingId, otherJob } = await setup();
    const [native] = await db
      .insert(offers)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: siblingId,
        candidateId,
        jobId: otherJob.jobId,
        status: "sent",
        title: "Native offer",
        createdById: fx.userId,
        esignSubmissionId: "native:doc-1",
      })
      .returning({ id: offers.id });
    const [envelope] = await db
      .insert(signatureEnvelopes)
      .values({
        workspaceId: fx.workspaceId,
        provider: "native",
        providerEnvelopeId: "native:doc-1",
        kind: "offer",
        status: "sent",
        offerId: native!.id,
      })
      .returning({ id: signatureEnvelopes.id });
    await db.update(offers).set({ signatureEnvelopeRefId: envelope!.id }).where(eq(offers.id, native!.id));
    const [recipient] = await db
      .insert(signatureRecipients)
      .values({
        workspaceId: fx.workspaceId,
        envelopeId: envelope!.id,
        providerRecipientId: `native:${crypto.randomUUID()}`,
        email: "sibling@example.test",
        name: "Sibling Candidate",
        status: "sent",
      })
      .returning({ id: signatureRecipients.id });

    const hire = await db.transaction((tx) =>
      applyTransitionInTx(tx, { workspaceId: fx.workspaceId, applicationId: hiredId, actorUserId: fx.userId, transition: { kind: "hire" } }),
    );
    // Provider calls never happen inside the hire transaction.
    expect(esignMock.archiveSubmissionIdempotent).not.toHaveBeenCalled();

    const [offer] = await db.select().from(offers).where(eq(offers.id, native!.id));
    expect(offer.status).toBe("withdrawn");
    expect(offer.decidedAt).not.toBeNull();
    const [voided] = await db.select().from(signatureEnvelopes).where(eq(signatureEnvelopes.id, envelope!.id));
    expect(voided).toMatchObject({ status: "voided", voidReason: "hired_for_another_role" });
    const [voidedRecipient] = await db.select().from(signatureRecipients).where(eq(signatureRecipients.id, recipient!.id));
    expect(voidedRecipient.status).toBe("voided");
    const offerActivity = await db
      .select({ metadata: activityEvents.metadata })
      .from(activityEvents)
      .where(and(eq(activityEvents.entityId, siblingId), eq(activityEvents.type, "offer.withdrawn")));
    expect(offerActivity).toHaveLength(1);
    expect(hire.effects.closedOffers).toHaveLength(1);
  });

  it("archives a DocuSeal request only after the hire commits, and tolerates a provider failure", async () => {
    const { candidateId, hiredId, siblingId, otherJob } = await setup();
    await db.insert(offers).values({
      workspaceId: fx.workspaceId,
      applicationId: siblingId,
      candidateId,
      jobId: otherJob.jobId,
      status: "sent",
      title: "DocuSeal offer",
      createdById: fx.userId,
      esignSubmissionId: "ds-123",
    });
    const hire = await db.transaction((tx) =>
      applyTransitionInTx(tx, { workspaceId: fx.workspaceId, applicationId: hiredId, actorUserId: fx.userId, transition: { kind: "hire" } }),
    );
    expect(esignMock.archiveSubmissionIdempotent).not.toHaveBeenCalled();

    esignMock.archiveSubmissionIdempotent.mockRejectedValueOnce(new Error("provider down"));
    await expect(
      finishTransitionEffects({ workspaceId: fx.workspaceId, actorUserId: fx.userId, effects: [hire.effects] }),
    ).resolves.toEqual({ emailWarning: undefined });
    expect(esignMock.archiveSubmissionIdempotent).toHaveBeenCalledWith(expect.anything(), "ds-123");
    const [offer] = await db.select({ status: offers.status }).from(offers).where(eq(offers.applicationId, siblingId));
    expect(offer.status).toBe("withdrawn");
  });

  it("withdraws nothing when the candidate has no other active application", async () => {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.interview!.id });
    const hire = await db.transaction((tx) =>
      applyTransitionInTx(tx, {
        workspaceId: fx.workspaceId,
        applicationId,
        actorUserId: fx.userId,
        transition: { kind: "hire", withoutOfferReason: "Signed a paper contract on site" },
      }),
    );
    expect(hire.effects.closedOffers).toEqual([]);
    expect(hire.effects.events.every((pending) => pending.event.aggregateId === applicationId)).toBe(true);
  });
});
