import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";

import * as t from "@harly/db";
import { db } from "@harly/db";

import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const storageDelete = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));
vi.mock("@/lib/storage", () => ({ storage: { delete: storageDelete } }));
vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});

import { mergeCandidates } from "./merge";
import {
  anonymizeCandidateForRetention,
  cleanAnonymizedCandidate,
  findAnonymizedCandidatesToClean,
  findDueCandidatesForRetention,
} from "./retention";

const LONG_AGO = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);

describe.skipIf(!runPipelineIntegration)("retention: review findings (database)", { timeout: 60_000 }, () => {
  let fx: PipelineFixture;
  let admin: string;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    admin = await addMember(fx.workspaceId, "admin", "admin");
  });
  beforeEach(() => {
    storageDelete.mockReset().mockResolvedValue(undefined);
  });
  afterAll(async () => {
    await db.delete(t.documentLegalHolds).where(eq(t.documentLegalHolds.workspaceId, fx.workspaceId));
    await fx?.cleanup();
    await removeUsers([admin]);
  });

  async function addCandidate(values: Partial<typeof t.candidates.$inferInsert> = {}) {
    const [candidate] = await db
      .insert(t.candidates)
      .values({
        workspaceId: fx.workspaceId,
        firstName: "Maria",
        lastName: "Delgado",
        email: `${randomUUID()}@example.test`,
        updatedAt: LONG_AGO,
        ...values,
      })
      .returning();
    return candidate!;
  }

  const anonymize = (candidateId: string) => anonymizeCandidateForRetention(candidateId, fx.workspaceId, 12);
  const settle = (candidateId: string) => cleanAnonymizedCandidate(candidateId, fx.workspaceId);

  async function addDocument(candidateId: string, values: Partial<typeof t.documents.$inferInsert> = {}) {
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
        // There before the anonymization, which is all a later pass looks at.
        createdAt: LONG_AGO,
        ...values,
      })
      .returning();
    await db.insert(t.documentAssociations).values({
      workspaceId: fx.workspaceId,
      documentId: document!.id,
      targetType: "candidate",
      targetId: candidateId,
    });
    return document!;
  }

  /**
   * What voiding a partly signed native request left behind on 0.2.x: no
   * `document_id` on the envelope, the document's pointers cleared, the working
   * copy deleted and every recipient marked voided. The only link is the
   * envelope id in the document's activity entry.
   */
  async function addVoidedOn02(candidateId: string) {
    const document = await addDocument(candidateId);
    const [envelope] = await db
      .insert(t.signatureEnvelopes)
      .values({ workspaceId: fx.workspaceId, provider: "native", providerEnvelopeId: randomUUID(), status: "voided", voidedAt: LONG_AGO })
      .returning();
    await db.insert(t.signatureRecipients).values({
      workspaceId: fx.workspaceId,
      envelopeId: envelope!.id,
      providerRecipientId: `native-voided:${randomUUID()}`,
      email: "signer@example.test",
      name: "Signer",
      status: "voided",
      signedAt: LONG_AGO,
    });
    await db.insert(t.activityEvents).values({
      workspaceId: fx.workspaceId,
      entityType: "document",
      entityId: document.id,
      type: "document.signature_voided",
      metadata: { provider: "native", envelopeId: envelope!.id, reason: "Maria asked" },
    });
    return { document, envelopeId: envelope!.id };
  }

  const documentsOf = (ids: string[]) =>
    db.select({ id: t.documents.id, name: t.documents.name }).from(t.documents).where(inArray(t.documents.id, ids));

  describe("a request voided on 0.2.x after somebody signed", () => {
    it("keeps the document and its file through every retention pass", async () => {
      const candidate = await addCandidate();
      const { document, envelopeId } = await addVoidedOn02(candidate.id);

      expect(await anonymize(candidate.id)).toBe("anonymized");
      for (let pass = 0; pass < 3; pass += 1) expect(await settle(candidate.id)).toBe("cleaned");

      expect(await documentsOf([document.id])).toEqual([{ id: document.id, name: "Retained document" }]);
      expect(storageDelete).not.toHaveBeenCalledWith(document.storageKey);
      // The link no longer depends on an activity entry.
      const [envelope] = await db.select().from(t.signatureEnvelopes).where(eq(t.signatureEnvelopes.id, envelopeId));
      expect(envelope?.documentId).toBe(document.id);
      const [entry] = await db.select().from(t.activityEvents).where(eq(t.activityEvents.entityId, document.id));
      expect(entry?.metadata).toEqual({ provider: undefined, envelopeId });
    });

    it("keeps a document whose link a pre-release build had already removed", async () => {
      const candidate = await addCandidate();
      const { document, envelopeId } = await addVoidedOn02(candidate.id);
      expect(await anonymize(candidate.id)).toBe("anonymized");
      // The state that build left after its first pass.
      await db.update(t.signatureEnvelopes).set({ documentId: null }).where(eq(t.signatureEnvelopes.id, envelopeId));
      await db.update(t.activityEvents).set({ metadata: {} }).where(eq(t.activityEvents.entityId, document.id));
      await db
        .update(t.activityEvents)
        .set({ metadata: { reason: "data_retention", redactionVersion: 3 } })
        .where(eq(t.activityEvents.entityId, candidate.id));
      await db.update(t.candidates).set({ anonymizedAt: new Date(Date.now() - 3_600_000) }).where(eq(t.candidates.id, candidate.id));

      expect((await findAnonymizedCandidatesToClean(1000)).map((row) => row.id)).toContain(candidate.id);
      expect(await settle(candidate.id)).toBe("cleaned");

      expect(await documentsOf([document.id])).toHaveLength(1);
      expect(storageDelete).not.toHaveBeenCalledWith(document.storageKey);
    });
  });

  describe("copies that carry the id of a merged duplicate", () => {
    /** A merged into B, then B into C. Copies name the person by each old id. */
    async function mergedChain() {
      const first = await addCandidate({ firstName: "Mariela", lastName: "Delgado" });
      const second = await addCandidate({ firstName: "Mari", lastName: "Delgado" });
      const survivor = await addCandidate();
      for (const [into, duplicate] of [[second.id, first.id], [survivor.id, second.id]] as const) {
        await mergeCandidates({ workspaceId: fx.workspaceId, actorUserId: admin, survivorId: into, duplicateId: duplicate });
      }
      return { first, second, survivor };
    }

    async function addCopies(duplicate: { id: string; email: string }) {
      const person = { id: duplicate.id, name: "Mariela Delgado", email: duplicate.email };
      const [endpoint] = await db
        .insert(t.webhookEndpoints)
        .values({ workspaceId: fx.workspaceId, url: "https://hooks.example.invalid", secretCiphertext: "c", secretIv: "i", secretTag: "t" })
        .returning();
      const [delivery] = await db
        .insert(t.webhookDeliveries)
        .values({ workspaceId: fx.workspaceId, endpointId: endpoint!.id, event: "candidate.created", payload: { candidate: person } })
        .returning();
      const [event] = await db
        .insert(t.domainEventOutbox)
        .values({
          workspaceId: fx.workspaceId,
          eventName: "candidate.created",
          eventVersion: 1,
          schemaVersion: 1,
          aggregateType: "candidate",
          aggregateId: duplicate.id,
          payload: { candidate: person },
        })
        .returning();
      const [receipt] = await db
        .insert(t.aiActionReceipts)
        .values({
          workspaceId: fx.workspaceId,
          actionId: randomUUID(),
          toolName: "get_candidate",
          requestHash: "h",
          status: "succeeded",
          result: { candidate: person },
          expiresAt: new Date(Date.now() + 86_400_000),
        })
        .returning();
      return async () => ({
        delivery: await db.select().from(t.webhookDeliveries).where(eq(t.webhookDeliveries.id, delivery!.id)),
        event: await db.select().from(t.domainEventOutbox).where(eq(t.domainEventOutbox.id, event!.id)),
        receipt: (await db.select().from(t.aiActionReceipts).where(eq(t.aiActionReceipts.id, receipt!.id)))[0]?.result,
      });
    }

    const gone = { delivery: [], event: [], receipt: null };

    it("clears them when the person is anonymized, through a chain of merges", async () => {
      const { first, second, survivor } = await mergedChain();
      // Merges made before chains were flattened still point at the middle record.
      await db.update(t.candidates).set({ mergedIntoId: second.id }).where(eq(t.candidates.id, first.id));
      const ofFirst = await addCopies(first);
      const ofSecond = await addCopies(second);

      expect(await anonymize(survivor.id)).toBe("anonymized");

      expect(await ofFirst()).toEqual(gone);
      expect(await ofSecond()).toEqual(gone);
    });

    it("clears them after the upgrade for a person already anonymized", async () => {
      const { first, survivor } = await mergedChain();
      expect(await anonymize(survivor.id)).toBe("anonymized");
      const copies = await addCopies(first);
      // As the earlier version left it: finished, under its own redaction version.
      await db
        .update(t.activityEvents)
        .set({ metadata: { reason: "data_retention", redactionVersion: 3, settled: true } })
        .where(eq(t.activityEvents.entityId, survivor.id));
      await db.update(t.candidates).set({ anonymizedAt: new Date(Date.now() - 3_600_000) }).where(eq(t.candidates.id, survivor.id));

      expect((await findAnonymizedCandidatesToClean(1000)).map((row) => row.id)).toContain(survivor.id);
      expect(await settle(survivor.id)).toBe("cleaned");

      expect(await copies()).toEqual(gone);
    });

    it("removes a chat that names the person only by a duplicate's id", async () => {
      const { first, survivor } = await mergedChain();
      const [conversation] = await db
        .insert(t.aiConversations)
        .values({ workspaceId: fx.workspaceId, userId: fx.userId, title: "Notes" })
        .returning();
      await db.insert(t.aiMessages).values({
        conversationId: conversation!.id,
        workspaceId: fx.workspaceId,
        role: "assistant",
        parts: [{ type: "text", text: `Profile ${first.id}: Mariela, mariela@example.test` }],
      });

      expect(await anonymize(survivor.id)).toBe("anonymized");

      expect(await db.select().from(t.aiConversations).where(eq(t.aiConversations.id, conversation!.id))).toEqual([]);
    });
  });

  it("does not let candidates under legal hold fill the retention queue", async () => {
    const held: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const candidate = await addCandidate({ updatedAt: new Date(LONG_AGO.getTime() - 10 ** 11) });
      const document = await addDocument(candidate.id);
      await db.insert(t.documentLegalHolds).values({
        workspaceId: fx.workspaceId,
        documentId: document.id,
        reason: "dispute",
        // A released hold still blocks retention, so it must not queue either.
        releasedAt: index === 0 ? new Date() : null,
      });
      held.push(candidate.id);
    }
    const free = await addCandidate({ updatedAt: new Date(LONG_AGO.getTime() - 10 ** 10) });
    await db
      .insert(t.workspaceSettings)
      .values({ organizationId: fx.workspaceId, dataRetentionEnabled: true, dataRetentionApplicantsMonths: 12 })
      .onConflictDoUpdate({ target: t.workspaceSettings.organizationId, set: { dataRetentionEnabled: true, dataRetentionApplicantsMonths: 12 } });

    const due = (await findDueCandidatesForRetention(1000)).filter((row) => row.workspaceId === fx.workspaceId);

    expect(due.map((row) => row.id)).toContain(free.id);
    for (const id of held) expect(due.map((row) => row.id)).not.toContain(id);
  });
});
