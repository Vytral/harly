import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { db, offers, signatureEnvelopes, signatureRecipients } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const mocks = vi.hoisted(() => ({
  session: { workspaceId: "", candidateId: "" },
  freshEsignContext: vi.fn(),
  getSubmission: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "portal-token" }) }),
  headers: async () => new Headers(),
}));
vi.mock("@/lib/portal-auth", () => ({
  PORTAL_SESSION_COOKIE: "portal-session",
  resolvePortalSession: async () => mocks.session,
}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => { throw new Error("no request context"); }),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/email/outbox-processor", () => ({
  enqueueEmailOutbox: vi.fn(async () => randomUUID()),
  processEmailOutbox: vi.fn(async () => ({ processed: 0, sent: 0, failed: 0 })),
}));
vi.mock("@/lib/esign/client", () => ({
  freshEsignContext: mocks.freshEsignContext,
  getSubmission: mocks.getSubmission,
  archiveSubmissionIdempotent: vi.fn(async () => undefined),
}));
vi.mock("@/lib/esign/webhook-sync", () => ({ syncDocumentsForEnvelope: vi.fn(async () => undefined) }));

import { getVectorFromDraw } from "@/features/documents/signature-vector";
import { ensureNativeOfferEnvelope, getOrCreateNativeOfferDocument } from "@/lib/esign/native/offer-signing";
import { signOfferNatively } from "@/features/portal/native-sign-actions";
import { applyOfferSignatureOutcome } from "@/features/offers/signature-decision";
import * as portalActions from "@/features/portal/actions";
import { declineOfferFromPortal } from "@/features/portal/offer-actions";

describe.skipIf(!runPipelineIntegration)("candidate answers after signing with DocuSeal", () => {
  let fx: PipelineFixture;
  let submissionCounter = Date.now() % 1_000_000;

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  function providerSays(status: "pending" | "completed", submitterStatus = status === "completed" ? "completed" : "awaiting") {
    mocks.getSubmission.mockImplementation(async (_ctx, id) => ({
      id: Number(id),
      status,
      completed_at: status === "completed" ? new Date().toISOString() : null,
      submitters: [{
        id: 7, status: submitterStatus, email: "signer@example.test",
        external_id: mocks.session.candidateId, embed_src: "https://sign.example.test/s/x",
        completed_at: submitterStatus === "completed" ? new Date().toISOString() : null,
        declined_at: null,
      }],
    }));
  }

  beforeEach(() => {
    mocks.freshEsignContext.mockResolvedValue({ baseUrl: "https://sign.example.test" });
    providerSays("pending");
  });

  /** A sent DocuSeal offer whose webhook has not arrived. */
  async function sentOffer() {
    const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.offer!.id });
    mocks.session = { workspaceId: fx.workspaceId, candidateId };
    const submissionId = String(++submissionCounter);
    const [envelope] = await db
      .insert(signatureEnvelopes)
      .values({ workspaceId: fx.workspaceId, provider: "docuseal", providerEnvelopeId: submissionId, kind: "offer", status: "sent" })
      .returning({ id: signatureEnvelopes.id });
    const [offer] = await db
      .insert(offers)
      .values({
        workspaceId: fx.workspaceId, applicationId, candidateId, jobId: fx.jobId,
        status: "sent", title: "Engineer", createdById: fx.userId,
        esignSubmissionId: submissionId, signatureEnvelopeRefId: envelope!.id,
      })
      .returning({ id: offers.id });
    await db.insert(signatureRecipients).values({
      workspaceId: fx.workspaceId, envelopeId: envelope!.id, providerRecipientId: "7",
      role: "signer", email: "signer@example.test", name: "Signer", clientUserId: candidateId, status: "sent",
    });
    return { offerId: offer!.id, applicationId, envelopeId: envelope!.id };
  }

  const statusOf = async (offerId: string) =>
    (await db.select({ status: offers.status }).from(offers).where(eq(offers.id, offerId)))[0]!.status;
  const decline = (offerId: string) => declineOfferFromPortal({ offerId, reasonCode: "other" });

  it("refuses a decline when DocuSeal says the candidate already signed", async () => {
    const { offerId } = await sentOffer();
    providerSays("completed");
    expect(await decline(offerId)).toMatchObject({ ok: false, signed: true });
    expect(await statusOf(offerId)).toBe("sent");
  });

  it("refuses a decline once the signature is recorded locally", async () => {
    const { offerId, envelopeId } = await sentOffer();
    await db.update(signatureRecipients).set({ status: "completed" }).where(eq(signatureRecipients.envelopeId, envelopeId));
    expect(await decline(offerId)).toMatchObject({ ok: false, signed: true });
    expect(await statusOf(offerId)).toBe("sent");
  });

  it("does not record a decline while DocuSeal cannot be asked", async () => {
    const { offerId } = await sentOffer();
    mocks.getSubmission.mockRejectedValue(new Error("DocuSeal API 502: bad gateway"));
    expect(await decline(offerId)).toMatchObject({ ok: false });
    expect(await statusOf(offerId)).toBe("sent");
  });

  it("still lets an unsigned offer be declined", async () => {
    const { offerId } = await sentOffer();
    expect(await decline(offerId)).toEqual({ ok: true });
    expect(await statusOf(offerId)).toBe("declined");
  });

  it("refuses a decline that races the webhook recording the signature", async () => {
    const { offerId, envelopeId } = await sentOffer();
    // The webhook has written the signature but not committed yet, and DocuSeal
    // answered the earlier check before the candidate finished.
    let commit!: () => void;
    const gate = new Promise<void>((resolve) => (commit = resolve));
    let written!: () => void;
    const holding = new Promise<void>((resolve) => (written = resolve));
    const webhook = db.transaction(async (tx) => {
      await tx.update(signatureEnvelopes).set({ status: "completed" }).where(eq(signatureEnvelopes.id, envelopeId));
      written();
      await gate;
    });
    await holding;
    const declined = decline(offerId);
    await new Promise((resolve) => setTimeout(resolve, 300));
    commit();
    await webhook;
    expect(await declined).toMatchObject({ ok: false, signed: true });
    expect(await statusOf(offerId)).toBe("sent");
  });

  it("refuses a second signing session once the signer has completed", async () => {
    const { applicationId } = await sentOffer();
    providerSays("pending", "completed");
    expect(await portalActions.createOfferSigningViewAction({ applicationId })).toMatchObject({ ok: false, signed: true });
  });

  it("reconciles a late webhook from the portal", async () => {
    const { offerId, applicationId } = await sentOffer();
    providerSays("completed");
    expect(await portalActions.checkOfferSignatureAction({ applicationId })).toEqual({ ok: true, state: "resolved" });
    expect(await statusOf(offerId)).toBe("accepted");
  });

  it("treats a webhook that arrives after reconciliation as already applied", async () => {
    const { offerId } = await sentOffer();
    const outcome = { workspaceId: fx.workspaceId, offerId, decision: "accepted" as const, signedAt: new Date() };
    await applyOfferSignatureOutcome({ ...outcome, source: "reconciliation" });
    expect(await applyOfferSignatureOutcome({ ...outcome, source: "docuseal" })).toEqual({ applied: true });
  });
});

describe.skipIf(!runPipelineIntegration)("concurrent answers to a native offer", () => {
  let fx: PipelineFixture;
  let uploadDir: string;
  const previous = { uploads: process.env.UPLOADS_DIR, key: process.env.AI_ENCRYPTION_KEY };

  beforeAll(async () => {
    uploadDir = await mkdtemp(path.join(os.tmpdir(), "harly-offer-answers-"));
    process.env.UPLOADS_DIR = uploadDir;
    process.env.AI_ENCRYPTION_KEY = "MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE=";
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
    if (previous.uploads === undefined) delete process.env.UPLOADS_DIR;
    else process.env.UPLOADS_DIR = previous.uploads;
    if (previous.key === undefined) delete process.env.AI_ENCRYPTION_KEY;
    else process.env.AI_ENCRYPTION_KEY = previous.key;
    await rm(uploadDir, { recursive: true, force: true });
  });

  /** A sent native offer, built the way sending one builds it. */
  async function nativeOffer() {
    const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.offer!.id });
    mocks.session = { workspaceId: fx.workspaceId, candidateId };
    const [draft] = await db
      .insert(offers)
      .values({ workspaceId: fx.workspaceId, applicationId, candidateId, jobId: fx.jobId, title: "Engineer", createdById: fx.userId })
      .returning();
    const prepared = await getOrCreateNativeOfferDocument({
      workspaceId: fx.workspaceId,
      offer: draft!,
      carryFields: [{ id: randomUUID(), type: "signature", page: 1, x: 0.1, y: 0.7, w: 0.3, h: 0.1 }],
    });
    await ensureNativeOfferEnvelope({ workspaceId: fx.workspaceId, offer: draft!, ...prepared! });
    await db.update(offers).set({ status: "sent" }).where(eq(offers.id, draft!.id));
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const drawn = await getVectorFromDraw(
      [{ points: [10, 100, 120, 40, 200, 110, 350, 30] }],
      { width: 400, height: 150 },
      pdfjs.SignatureExtractor as never,
    );
    const sign = () =>
      signOfferNatively({ offerId: draft!.id, signatureVectorBase64: drawn!.compressed!, consent: true });
    return { offerId: draft!.id, sign };
  }

  const statusOf = async (offerId: string) =>
    (await db.select({ status: offers.status }).from(offers).where(eq(offers.id, offerId)))[0]!.status;

  it("accepts one of two simultaneous signatures", async () => {
    const { offerId, sign } = await nativeOffer();
    const results = await Promise.all([sign(), sign()]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(await statusOf(offerId)).toBe("accepted");
  });

  it("applies either the signature or the decline, never both", async () => {
    const { offerId, sign } = await nativeOffer();
    const [signed, declined] = await Promise.all([
      sign(),
      declineOfferFromPortal({ offerId, reasonCode: "other" }),
    ]);
    expect([signed.ok, declined.ok].filter(Boolean)).toHaveLength(1);
    expect(await statusOf(offerId)).toBe(signed.ok ? "accepted" : "declined");
  });
});
