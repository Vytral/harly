import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  db,
  documentAssociations,
  offers,
  signatureEnvelopes,
  type Offer,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/email/outbox-processor", () => ({
  enqueueEmailOutbox: vi.fn(),
  processEmailOutbox: vi.fn(),
}));

import { hashOfferTerms } from "@/features/offers/core";
import { ensureNativeOfferEnvelope, getOrCreateNativeOfferDocument } from "./offer-signing";

describe.skipIf(!runPipelineIntegration)("native offer letter always matches the offer terms", () => {
  let fx: PipelineFixture;
  let uploadDir: string;
  const previousUploadsDir = process.env.UPLOADS_DIR;

  beforeAll(async () => {
    uploadDir = await mkdtemp(path.join(os.tmpdir(), "harly-offer-letter-"));
    process.env.UPLOADS_DIR = uploadDir;
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
    if (previousUploadsDir === undefined) delete process.env.UPLOADS_DIR;
    else process.env.UPLOADS_DIR = previousUploadsDir;
    await rm(uploadDir, { recursive: true, force: true });
  });

  async function draftOffer() {
    const stage = fx.stages.offer!;
    const { applicationId, candidateId } = await fx.addApplication({ stageId: stage.id });
    const [offer] = await db
      .insert(offers)
      .values({
        workspaceId: fx.workspaceId,
        applicationId,
        candidateId,
        jobId: fx.jobId,
        status: "draft",
        title: "Staff Engineer",
        salaryAmount: 100_000,
        currency: "USD",
        salaryPeriod: "annual",
        createdById: fx.userId,
      })
      .returning();
    return offer!;
  }

  const reload = async (id: string): Promise<Offer> =>
    (await db.select().from(offers).where(eq(offers.id, id)))[0]!;

  const FIELDS = [
    { id: "00000000-0000-4000-8000-000000000001", type: "signature" as const, page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.08, required: true },
  ];

  it("reuses the letter while the terms are unchanged", async () => {
    const offer = await draftOffer();
    const first = await getOrCreateNativeOfferDocument({ workspaceId: fx.workspaceId, offer });
    const stored = await reload(offer.id);
    expect(stored.letterTermsHash).toBe(hashOfferTerms(stored));
    const again = await getOrCreateNativeOfferDocument({ workspaceId: fx.workspaceId, offer: stored });
    expect(again?.documentId).toBe(first?.documentId);
  });

  it("replaces the letter and voids its signature request when the terms changed", async () => {
    const offer = await draftOffer();
    const first = await getOrCreateNativeOfferDocument({ workspaceId: fx.workspaceId, offer });
    const withLetter = await reload(offer.id);
    const envelope = await ensureNativeOfferEnvelope({
      workspaceId: fx.workspaceId,
      offer: withLetter,
      documentId: first!.documentId,
      fieldsSnapshot: FIELDS,
    });

    await db.update(offers).set({ salaryAmount: 140_000 }).where(eq(offers.id, offer.id));
    const edited = await reload(offer.id);
    const second = await getOrCreateNativeOfferDocument({ workspaceId: fx.workspaceId, offer: edited });

    expect(second?.documentId).not.toBe(first?.documentId);
    const after = await reload(offer.id);
    expect(after.letterTermsHash).toBe(hashOfferTerms(after));
    expect(after.esignSubmissionId).toBe(`native:${second!.documentId}`);

    const [oldEnvelope] = await db
      .select()
      .from(signatureEnvelopes)
      .where(eq(signatureEnvelopes.id, envelope.envelopeId));
    expect(oldEnvelope?.status).toBe("voided");

    const [current] = await db
      .select()
      .from(documentAssociations)
      .where(and(eq(documentAssociations.targetId, offer.id), eq(documentAssociations.targetType, "offer_letter")));
    expect(current?.documentId).toBe(second?.documentId);
    const [superseded] = await db
      .select()
      .from(documentAssociations)
      .where(and(eq(documentAssociations.targetId, offer.id), eq(documentAssociations.targetType, "offer_letter_superseded")));
    expect(superseded?.documentId).toBe(first?.documentId);
  });

  it("never replaces the letter of an offer that is already out", async () => {
    const offer = await draftOffer();
    const first = await getOrCreateNativeOfferDocument({ workspaceId: fx.workspaceId, offer });
    await db.update(offers).set({ status: "sent", salaryAmount: 1 }).where(eq(offers.id, offer.id));
    const sent = await reload(offer.id);
    const again = await getOrCreateNativeOfferDocument({ workspaceId: fx.workspaceId, offer: sent });
    expect(again?.documentId).toBe(first?.documentId);
  });

  it("keeps the field layout when only the deadline moves and the letter is rebuilt on purpose", async () => {
    const offer = await draftOffer();
    const first = await getOrCreateNativeOfferDocument({ workspaceId: fx.workspaceId, offer });
    await db.update(offers).set({ status: "sent" }).where(eq(offers.id, offer.id));
    const sent = await reload(offer.id);
    const rebuilt = await getOrCreateNativeOfferDocument({
      workspaceId: fx.workspaceId,
      offer: { ...sent, expiresAt: new Date(Date.now() + 5 * 86_400_000) },
      carryFields: FIELDS,
      regenerate: true,
    });
    expect(rebuilt?.documentId).not.toBe(first?.documentId);
    expect(Array.isArray(rebuilt?.fieldsSnapshot)).toBe(true);
    expect((rebuilt?.fieldsSnapshot as unknown[]).length).toBe(1);
  });
});
