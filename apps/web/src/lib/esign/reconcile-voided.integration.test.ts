import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import * as t from "@harly/db";
import { db } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

/** A stand-in DocuSeal holding the state of each submission. */
const provider = vi.hoisted(() => ({
  submissions: new Map<string, { status: string; completed_at: string | null; archived_at: string | null }>(),
  archives: [] as string[],
  down: false,
  archiveFails: false,
  signsBeforeArchive: false,
  wrongAddress: false,
  /** Runs while the first status read is in flight. */
  duringRead: null as null | (() => Promise<void>),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => {
    throw new Error("no request context in tests");
  }),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/storage", () => ({
  storage: {
    put: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
    read: vi.fn(async () => Buffer.from("%PDF-1.4\n%%EOF")),
  },
}));
vi.mock("@/lib/ssrf", () => ({
  resolveSafeAddress: vi.fn(),
  safeFetchHttp: vi.fn(async (url: string, init?: RequestInit) => {
    if (provider.down) throw new Error("connect ECONNREFUSED");
    const { pathname } = new URL(url);
    if (provider.wrongAddress) return new Response("<h1>Not Found</h1>", { status: 404 });
    if (pathname === "/api/submissions") return Response.json({ data: [] });
    const id = pathname.match(/^\/api\/submissions\/(\d+)$/)?.[1];
    if (!id) return new Response("%PDF-1.4\n%%EOF");
    const submission = provider.submissions.get(id);
    if (!submission) return Response.json({ error: "Not Found" }, { status: 404 });
    if (init?.method === "DELETE") {
      provider.archives.push(id);
      if (provider.signsBeforeArchive) Object.assign(submission, { status: "completed", completed_at: new Date().toISOString() });
      if (provider.archiveFails) return new Response("unavailable", { status: 503 });
      submission.archived_at = new Date().toISOString();
      return Response.json({ id: Number(id) });
    }
    const body = { id: Number(id), ...submission, combined_document_url: "https://sign.example.test/file/signed.pdf", submitters: [] };
    const during = provider.duringRead;
    provider.duringRead = null;
    await during?.();
    return Response.json(body);
  }),
}));

import { POST as webhook } from "@/app/api/integrations/docuseal/webhook/route";
import { anonymizeCandidateForRetention, cleanAnonymizedCandidate } from "@/features/candidates/retention";
import { encryptSecret } from "@/lib/crypto";
import { claimEnvelope, reconcileEnvelope } from "@/lib/esign/reconcile";

const SECRET = "test-docuseal-webhook-secret";
const LONG_AGO = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);

describe.skipIf(!runPipelineIntegration)("DocuSeal requests voided in Harly (database)", { timeout: 60_000 }, () => {
  let fx: PipelineFixture;
  let nextSubmission = 5000;
  const previousEncryptionKey = process.env.AI_ENCRYPTION_KEY;

  beforeAll(async () => {
    process.env.AI_ENCRYPTION_KEY = "MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE=";
    fx = await createPipelineFixture();
    const token = encryptSecret("test-api-token");
    const secret = encryptSecret(SECRET);
    await db.insert(t.workspaceSettings).values({
      organizationId: fx.workspaceId,
      docusealEnabled: true,
      docusealUrl: "https://sign.example.test",
      docusealApiTokenCiphertext: token.ciphertext,
      docusealApiTokenIv: token.iv,
      docusealApiTokenTag: token.tag,
      docusealWebhookSecretCiphertext: secret.ciphertext,
      docusealWebhookSecretIv: secret.iv,
      docusealWebhookSecretTag: secret.tag,
    });
  });
  beforeEach(() => {
    Object.assign(provider, { down: false, archiveFails: false, signsBeforeArchive: false, wrongAddress: false, duringRead: null, archives: [] });
  });
  afterAll(async () => {
    await fx?.cleanup();
    if (previousEncryptionKey === undefined) delete process.env.AI_ENCRYPTION_KEY;
    else process.env.AI_ENCRYPTION_KEY = previousEncryptionKey;
  });

  async function addPerson() {
    const [candidate] = await db
      .insert(t.candidates)
      .values({ workspaceId: fx.workspaceId, firstName: "Maria", lastName: "Delgado", email: `${randomUUID()}@example.test`, updatedAt: LONG_AGO })
      .returning();
    const [application] = await db
      .insert(t.applications)
      .values({ workspaceId: fx.workspaceId, candidateId: candidate!.id, jobId: fx.jobId, currentStageId: fx.stages.rejected!.id, status: "rejected", updatedAt: LONG_AGO })
      .returning();
    return { id: candidate!.id, applicationId: application!.id };
  }
  type Person = Awaited<ReturnType<typeof addPerson>>;

  async function addEnvelope(values: Partial<typeof t.signatureEnvelopes.$inferInsert> = {}) {
    const submissionId = String(++nextSubmission);
    provider.submissions.set(submissionId, { status: "pending", completed_at: null, archived_at: null });
    const [envelope] = await db
      .insert(t.signatureEnvelopes)
      .values({ workspaceId: fx.workspaceId, provider: "docuseal", providerEnvelopeId: submissionId, status: "sent", createdById: fx.userId, ...values })
      .returning();
    return envelope!;
  }

  /** A document of theirs sent through DocuSeal; `signed` keeps it as evidence. */
  async function addSentDocument(person: Person, options: { signed?: boolean } = {}) {
    const envelope = await addEnvelope();
    const [document] = await db
      .insert(t.documents)
      .values({
        workspaceId: fx.workspaceId,
        name: "Maria Delgado contract",
        originalName: "Maria Delgado.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1,
        checksum: "c",
        storageKey: `workspaces/${fx.workspaceId}/documents/${randomUUID()}`,
        signatureStatus: "pending",
        signatureProvider: "docuseal",
        signatureEnvelopeId: envelope.providerEnvelopeId,
        signatureEnvelopeRefId: envelope.id,
        createdAt: LONG_AGO,
      })
      .returning();
    await db.insert(t.documentAssociations).values({ workspaceId: fx.workspaceId, documentId: document!.id, targetType: "candidate", targetId: person.id });
    if (options.signed) {
      await db.insert(t.signatureEvents).values({ workspaceId: fx.workspaceId, envelopeId: envelope.id, eventKey: randomUUID(), eventType: "form.completed", payload: {} });
    }
    return { envelope, documentId: document!.id };
  }

  /** An offer out for signature: DocuSeal offers have no document until signed. */
  async function addSentOffer(person: Person, status: "sent" | "withdrawn" = "sent") {
    const [offer] = await db
      .insert(t.offers)
      .values({ workspaceId: fx.workspaceId, applicationId: person.applicationId, candidateId: person.id, jobId: fx.jobId, status, title: "Engineer", createdById: fx.userId })
      .returning();
    const envelope = await addEnvelope({ kind: "offer", offerId: offer!.id });
    await db
      .update(t.offers)
      .set({ signatureEnvelopeRefId: envelope.id, esignSubmissionId: envelope.providerEnvelopeId })
      .where(eq(t.offers.id, offer!.id));
    return { envelope, offerId: offer!.id };
  }

  const read = async (id: string) =>
    (await db.select().from(t.signatureEnvelopes).where(eq(t.signatureEnvelopes.id, id)))[0]!;
  const statusOf = async (documentId: string) =>
    (await db.select({ status: t.documents.signatureStatus }).from(t.documents).where(eq(t.documents.id, documentId)))[0]?.status;
  const reconcile = async (envelopeId: string) => reconcileEnvelope(await read(envelopeId));
  const remote = (envelope: { providerEnvelopeId: string }) => provider.submissions.get(envelope.providerEnvelopeId)!;
  const anonymize = (person: Person) => anonymizeCandidateForRetention(person.id, fx.workspaceId, 12);
  const signedCopies = async (envelopeId: string) =>
    db
      .select({ documentId: t.signatureArtifacts.documentId })
      .from(t.signatureArtifacts)
      .where(and(eq(t.signatureArtifacts.envelopeId, envelopeId), eq(t.signatureArtifacts.kind, "signed_document")));
  const candidateDocumentsOf = async (person: Person) =>
    db
      .select({ name: t.documents.name, signatureStatus: t.documents.signatureStatus, signatureUrl: t.documents.signatureUrl })
      .from(t.documents)
      .innerJoin(t.documentAssociations, eq(t.documentAssociations.documentId, t.documents.id))
      .where(and(eq(t.documentAssociations.targetType, "candidate"), eq(t.documentAssociations.targetId, person.id)));

  it("archives the request of an anonymized candidate, once, and leaves the kept document alone", async () => {
    const person = await addPerson();
    const { envelope, documentId } = await addSentDocument(person, { signed: true });
    expect(await anonymize(person)).toBe("anonymized");
    expect((await read(envelope.id)).nextReconcileAt!.getTime()).toBeLessThanOrEqual(Date.now());

    expect(await reconcile(envelope.id)).toBe("succeeded");
    expect(await reconcile(envelope.id)).toBe("succeeded");

    expect(provider.archives).toEqual([envelope.providerEnvelopeId]);
    expect(await statusOf(documentId)).toBe("unsigned");
    expect((await read(envelope.id)).status).toBe("voided");
  });

  it("closes and archives an offer request that has no document", async () => {
    const person = await addPerson();
    const { envelope } = await addSentOffer(person);

    expect(await anonymize(person)).toBe("anonymized");
    expect((await read(envelope.id)).status).toBe("voided");
    await reconcile(envelope.id);

    expect(provider.archives).toEqual([envelope.providerEnvelopeId]);
  });

  it("closes such a request on the next pass for somebody anonymized before", async () => {
    const person = await addPerson();
    const { envelope } = await addSentOffer(person);
    await db.update(t.candidates).set({ anonymizedAt: LONG_AGO }).where(eq(t.candidates.id, person.id));

    expect(await cleanAnonymizedCandidate(person.id, fx.workspaceId)).toBe("cleaned");

    expect((await read(envelope.id)).status).toBe("voided");
  });

  it("archives a request a person voided, without touching the documents", async () => {
    const person = await addPerson();
    const { envelope, documentId } = await addSentDocument(person);
    await db.update(t.signatureEnvelopes).set({ status: "voided", voidReason: "offer_withdrawn" }).where(eq(t.signatureEnvelopes.id, envelope.id));
    await db.update(t.documents).set({ signatureStatus: "unsigned" }).where(eq(t.documents.id, documentId));

    await reconcile(envelope.id);

    expect(provider.archives).toEqual([envelope.providerEnvelopeId]);
    expect(await statusOf(documentId)).toBe("unsigned");
  });

  it("still marks the documents declined when DocuSeal itself withdrew the request", async () => {
    const person = await addPerson();
    const { envelope, documentId } = await addSentDocument(person);
    remote(envelope).status = "expired";

    await reconcile(envelope.id);

    expect(provider.archives).toEqual([]);
    expect(await statusOf(documentId)).toBe("declined");
  });

  it.each([
    ["is unreachable", () => (provider.down = true)],
    ["refuses the archive", () => (provider.archiveFails = true)],
  ])("retries with backoff while DocuSeal %s", async (_label, fail) => {
    const person = await addPerson();
    const { envelope } = await addSentOffer(person);
    await anonymize(person);
    fail();

    expect(await reconcile(envelope.id)).toBe("failed");
    const first = await read(envelope.id);
    expect(await reconcile(envelope.id)).toBe("failed");
    const second = await read(envelope.id);

    expect(first).toMatchObject({ status: "voided", reconcileAttempts: 1 });
    expect(first.reconcileError).toBeTruthy();
    expect(second.reconcileAttempts).toBe(2);
    expect(second.nextReconcileAt!.getTime() - second.lastReconciledAt!.getTime()).toBe(120_000);

    Object.assign(provider, { down: false, archiveFails: false });
    expect(await reconcile(envelope.id)).toBe("succeeded");
    expect(remote(envelope).archived_at).toBeTruthy();
    expect(await read(envelope.id)).toMatchObject({ reconcileAttempts: 0, reconcileError: null });
  });

  it("treats a request DocuSeal no longer has as closed, and stops asking", async () => {
    const person = await addPerson();
    const { envelope } = await addSentOffer(person);
    await anonymize(person);
    provider.submissions.delete(envelope.providerEnvelopeId);

    expect(await reconcile(envelope.id)).toBe("succeeded");

    const after = await read(envelope.id);
    expect(after).toMatchObject({ status: "voided", reconcileAttempts: 0, reconcileError: null });
    expect(after.nextReconcileAt!.getTime() - Date.now()).toBeGreaterThan(7 * 24 * 60 * 60 * 1000);
  });

  it("keeps retrying a 404 that is the address's, not the submission's", async () => {
    const person = await addPerson();
    const { envelope } = await addSentOffer(person);
    await anonymize(person);
    provider.wrongAddress = true;

    expect(await reconcile(envelope.id)).toBe("failed");
  });

  it("retries while the DocuSeal connection is gone", async () => {
    const person = await addPerson();
    const { envelope } = await addSentOffer(person);
    await anonymize(person);
    await db.update(t.workspaceSettings).set({ docusealEnabled: false }).where(eq(t.workspaceSettings.organizationId, fx.workspaceId));
    try {
      expect(await reconcile(envelope.id)).toBe("failed");
    } finally {
      await db.update(t.workspaceSettings).set({ docusealEnabled: true }).where(eq(t.workspaceSettings.organizationId, fx.workspaceId));
    }
    expect((await read(envelope.id)).status).toBe("voided");
  });

  it("lets one of several reconcilers send the archive", async () => {
    const person = await addPerson();
    const { envelope } = await addSentOffer(person);
    await anonymize(person);
    const row = await read(envelope.id);
    const now = new Date();

    const claims = await Promise.all([claimEnvelope(row, now), claimEnvelope(row, now), claimEnvelope(row, now)]);

    expect(claims.filter(Boolean)).toHaveLength(1);
  });

  it("does not write the provider's status over a request voided while it was being read", async () => {
    const person = await addPerson();
    const { envelope, documentId } = await addSentDocument(person, { signed: true });
    provider.duringRead = async () => void (await anonymize(person));

    await reconcileEnvelope(envelope);

    expect((await read(envelope.id)).status).toBe("voided");
    expect(await statusOf(documentId)).toBe("unsigned");
  });

  it.each([
    ["before retention ran", () => undefined],
    ["between the status read and the archive", () => (provider.signsBeforeArchive = true)],
  ])("saves the signed copy of a request completed %s", async (label, arrange) => {
    const person = await addPerson();
    // Not yet known to be signed, so retention erases the unsigned original.
    const { envelope, documentId } = await addSentDocument(person);
    await anonymize(person);
    expect(await statusOf(documentId)).toBeUndefined();
    if (label === "before retention ran") Object.assign(remote(envelope), { status: "completed", completed_at: new Date().toISOString() });
    arrange();

    expect(await reconcile(envelope.id)).toBe("succeeded");
    expect(await reconcile(envelope.id)).toBe("succeeded");

    expect(await signedCopies(envelope.id)).toHaveLength(1);
    expect(await candidateDocumentsOf(person)).toEqual([{ name: "Retained document", signatureStatus: "signed", signatureUrl: null }]);
    expect((await read(envelope.id)).status).toBe("voided");
  });

  it("leaves a saved late signature deleted when an admin deletes it", async () => {
    const person = await addPerson();
    const { envelope } = await addSentOffer(person);
    await anonymize(person);
    Object.assign(remote(envelope), { status: "completed", completed_at: new Date().toISOString() });
    await reconcile(envelope.id);
    const [copy] = await signedCopies(envelope.id);
    // What deleting a document does.
    await db.delete(t.signatureArtifacts).where(eq(t.signatureArtifacts.documentId, copy!.documentId!));
    await db.delete(t.documents).where(eq(t.documents.id, copy!.documentId!));

    expect(await reconcile(envelope.id)).toBe("succeeded");

    expect(await candidateDocumentsOf(person)).toEqual([]);
  });

  it("does not touch a request again once retention has closed it", async () => {
    const person = await addPerson();
    const { envelope } = await addSentOffer(person);
    await anonymize(person);
    const closed = await read(envelope.id);

    expect(await cleanAnonymizedCandidate(person.id, fx.workspaceId)).toBe("cleaned");

    expect(await read(envelope.id)).toEqual(closed);
  });

  it("saves a signed offer under the neutral name for an anonymized candidate", async () => {
    const person = await addPerson();
    const { envelope } = await addSentOffer(person);
    await anonymize(person);
    Object.assign(remote(envelope), { status: "completed", completed_at: new Date().toISOString() });

    expect(await reconcile(envelope.id)).toBe("succeeded");

    expect(provider.archives).toEqual([]);
    expect(await signedCopies(envelope.id)).toHaveLength(1);
    expect(await candidateDocumentsOf(person)).toEqual([{ name: "Retained document", signatureStatus: "signed", signatureUrl: null }]);
  });

  it("ignores a webhook about a request voided in Harly, apart from waking the reconciliation", async () => {
    const person = await addPerson();
    const { envelope, documentId } = await addSentDocument(person, { signed: true });
    await anonymize(person);
    remote(envelope).status = "archived";

    const response = await webhook(
      new NextRequest(`https://ci.example.invalid/api/integrations/docuseal/webhook?ws=${fx.workspaceId}`, {
        method: "POST",
        headers: { "x-docuseal-secret": SECRET },
        body: JSON.stringify({ event_type: "submission.archived", timestamp: new Date().toISOString(), data: { id: Number(envelope.providerEnvelopeId) } }),
      }),
    );

    expect(response.status).toBe(200);
    expect(await statusOf(documentId)).toBe("unsigned");
  });
});
