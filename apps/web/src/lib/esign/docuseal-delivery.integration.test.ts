import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  db,
  documents,
  offers,
  signatureArtifacts,
  signatureEnvelopes,
  workspaceSettings,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

/** A stand-in DocuSeal: only the calls these paths make. */
const provider = vi.hoisted(() => ({ downloadsFail: false }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => {
    throw new Error("no request context in tests");
  }),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/email/outbox-processor", () => ({
  enqueueEmailOutbox: vi.fn(async () => randomUUID()),
  processEmailOutbox: vi.fn(async () => ({ processed: 0, sent: 0, failed: 0 })),
}));
vi.mock("@/lib/storage", () => ({
  storage: {
    put: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
    read: vi.fn(async () => Buffer.from("%PDF-1.4\n%%EOF")),
  },
}));
vi.mock("@/lib/ssrf", () => ({
  resolveSafeAddress: vi.fn(),
  safeFetchHttp: vi.fn(async (url: string) => {
    const { pathname } = new URL(url);
    // Body copied from docuseal/docuseal:3.3.4.
    if (/\/api\/submissions\/(html|pdf)$/.test(pathname)) {
      return Response.json(
        { status: 404, message: "This feature is available in Pro Edition: https://www.docuseal.com/pricing" },
        { status: 404 },
      );
    }
    const id = pathname.match(/^\/api\/submissions\/(\d+)$/)?.[1];
    if (id) {
      return Response.json({
        id: Number(id),
        status: "completed",
        combined_document_url: "https://sign.example.test/file/signed.pdf",
        submitters: [],
      });
    }
    // Slow enough that concurrent deliveries overlap before any of them saves.
    await new Promise((resolve) => setTimeout(resolve, 100));
    return provider.downloadsFail
      ? new Response("unavailable", { status: 503 })
      : new Response("%PDF-1.4\n%%EOF");
  }),
}));

import { POST as webhook } from "@/app/api/integrations/docuseal/webhook/route";
import { OfferLifecycleError, sendOfferNow } from "@/features/offers/lifecycle";
import { encryptSecret } from "@/lib/crypto";
import { sendDocumentForEnvelope } from "@/lib/esign/document-signing";

const SECRET = "test-docuseal-webhook-secret";

describe.skipIf(!runPipelineIntegration)("DocuSeal delivery and editions (database)", () => {
  let fx: PipelineFixture;
  let nextSubmission = 1000;
  const previousEncryptionKey = process.env.AI_ENCRYPTION_KEY;

  beforeAll(async () => {
    process.env.AI_ENCRYPTION_KEY = "MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE=";
    fx = await createPipelineFixture();
    const token = encryptSecret("test-api-token");
    const secret = encryptSecret(SECRET);
    await db.insert(workspaceSettings).values({
      organizationId: fx.workspaceId,
      docusealEnabled: true,
      docusealUrl: "https://sign.example.test",
      docusealApiTokenCiphertext: token.ciphertext,
      docusealApiTokenIv: token.iv,
      docusealApiTokenTag: token.tag,
      docusealWebhookSecretCiphertext: secret.ciphertext,
      docusealWebhookSecretIv: secret.iv,
      docusealWebhookSecretTag: secret.tag,
      offerSignatureChannel: "esign",
    });
  });
  afterAll(async () => {
    await fx?.cleanup();
    if (previousEncryptionKey === undefined) delete process.env.AI_ENCRYPTION_KEY;
    else process.env.AI_ENCRYPTION_KEY = previousEncryptionKey;
  });

  async function addOffer(values: Partial<typeof offers.$inferInsert> = {}) {
    const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.offer!.id });
    const [offer] = await db
      .insert(offers)
      .values({
        workspaceId: fx.workspaceId,
        applicationId,
        candidateId,
        jobId: fx.jobId,
        status: "draft",
        title: "Staff Engineer",
        createdById: fx.userId,
        ...values,
      })
      .returning();
    return offer!;
  }

  async function addEnvelope(kind: "offer" | "document") {
    const submissionId = String(++nextSubmission);
    const [envelope] = await db
      .insert(signatureEnvelopes)
      .values({
        workspaceId: fx.workspaceId,
        provider: "docuseal",
        providerEnvelopeId: submissionId,
        kind,
        status: "sent",
      })
      .returning({ id: signatureEnvelopes.id });
    return { submissionId, envelopeId: envelope!.id };
  }

  async function addDocument(values: Partial<typeof documents.$inferInsert> = {}) {
    const [document] = await db
      .insert(documents)
      .values({
        workspaceId: fx.workspaceId,
        name: "Agreement",
        originalName: "agreement.pdf",
        mimeType: "application/pdf",
        sizeBytes: 14,
        checksum: "0".repeat(64),
        storageKey: `test/${randomUUID()}.pdf`,
        status: "active",
        ownerId: fx.userId,
        createdById: fx.userId,
        ...values,
      })
      .returning({ id: documents.id });
    return document!.id;
  }

  async function deliver(submissionId: string) {
    const response = await webhook(
      new NextRequest(`https://harly.example.test/api/integrations/docuseal/webhook?ws=${fx.workspaceId}`, {
        method: "POST",
        headers: {
          "x-docuseal-secret": SECRET,
          "x-docuseal-signature": `${Math.floor(Date.now() / 1000)}.${"a".repeat(64)}`,
        },
        body: JSON.stringify({
          event_type: "submission.completed",
          timestamp: "2026-07-01T10:00:00.000Z",
          data: { id: Number(submissionId), status: "completed" },
        }),
      }),
    );
    return response.status;
  }

  const signedArtifacts = (envelopeId: string) =>
    db
      .select({ id: signatureArtifacts.id })
      .from(signatureArtifacts)
      .where(and(eq(signatureArtifacts.envelopeId, envelopeId), eq(signatureArtifacts.kind, "signed_document")));

  it("answers 2xx to every copy of an offer completion delivered at once", async () => {
    const { submissionId, envelopeId } = await addEnvelope("offer");
    const offer = await addOffer({
      status: "sent",
      sentAt: new Date(),
      esignSubmissionId: submissionId,
      signatureEnvelopeRefId: envelopeId,
    });

    const statuses = await Promise.all([deliver(submissionId), deliver(submissionId), deliver(submissionId)]);

    expect(statuses).toEqual([200, 200, 200]);
    expect(await signedArtifacts(envelopeId)).toHaveLength(1);
    const [after] = await db.select({ status: offers.status }).from(offers).where(eq(offers.id, offer.id));
    expect(after!.status).toBe("accepted");
  });

  it("answers 2xx to every copy of a document completion delivered at once", async () => {
    const { submissionId, envelopeId } = await addEnvelope("document");
    await addDocument({
      signatureStatus: "pending",
      signatureProvider: "docuseal",
      signatureEnvelopeId: submissionId,
      signatureEnvelopeRefId: envelopeId,
    });

    const statuses = await Promise.all([deliver(submissionId), deliver(submissionId), deliver(submissionId)]);

    expect(statuses).toEqual([200, 200, 200]);
    expect(await signedArtifacts(envelopeId)).toHaveLength(1);
  });

  it("keeps a real failure an error so DocuSeal retries", async () => {
    const { submissionId, envelopeId } = await addEnvelope("document");
    await addDocument({
      signatureStatus: "pending",
      signatureProvider: "docuseal",
      signatureEnvelopeId: submissionId,
      signatureEnvelopeRefId: envelopeId,
    });

    provider.downloadsFail = true;
    expect(await deliver(submissionId)).toBe(500);
    expect(await signedArtifacts(envelopeId)).toHaveLength(0);
    provider.downloadsFail = false;
    expect(await deliver(submissionId)).toBe(200);
    expect(await signedArtifacts(envelopeId)).toHaveLength(1);
  });

  it("says the edition cannot do it and leaves the offer unsent", async () => {
    const offer = await addOffer();

    const error = await sendOfferNow({
      workspaceId: fx.workspaceId,
      offerId: offer.id,
      actorUserId: fx.userId,
    }).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(OfferLifecycleError);
    expect((error as OfferLifecycleError).code).toBe("signingEditionUnsupported");
    const [after] = await db.select().from(offers).where(eq(offers.id, offer.id));
    expect(after).toMatchObject({ status: "draft", sentAt: null, esignSubmissionId: null });
    expect(
      await db.select().from(signatureEnvelopes).where(eq(signatureEnvelopes.offerId, offer.id)),
    ).toHaveLength(0);
  });

  it("says the same when a document is sent", async () => {
    const documentId = await addDocument();

    const result = await sendDocumentForEnvelope({
      workspaceId: fx.workspaceId,
      documentId,
      actorId: fx.userId,
      recipientEmail: "signer@example.test",
      recipientName: "Sam Signer",
      subject: "Please sign",
      message: null,
    });

    expect(result).toEqual({ ok: false, error: expect.stringContaining("DocuSeal Pro") });
    const [after] = await db.select().from(documents).where(eq(documents.id, documentId));
    expect(after).toMatchObject({ signatureStatus: "unsigned", signatureEnvelopeId: null });
  });
});
