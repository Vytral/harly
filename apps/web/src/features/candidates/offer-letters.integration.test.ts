import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";

import * as t from "@harly/db";
import { db } from "@harly/db";

import { visibleAssociationTargets } from "@/features/documents/association-scope";
import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const storageDelete = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/storage", () => ({ storage: { delete: storageDelete } }));
vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});

import { permanentlyDeleteCandidate } from "./data";
import {
  anonymizeCandidateForRetention,
  cleanAnonymizedCandidate,
  findAnonymizedCandidatesToClean,
  findDueCandidatesForRetention,
} from "./retention";

const LONG_AGO = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
type LetterType = "offer_letter" | "offer_letter_superseded";

describe.skipIf(!runPipelineIntegration)("offer letters belong to the person (database)", { timeout: 60_000 }, () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    await db
      .insert(t.workspaceSettings)
      .values({ organizationId: fx.workspaceId, dataRetentionEnabled: true, dataRetentionApplicantsMonths: 12 })
      .onConflictDoUpdate({ target: t.workspaceSettings.organizationId, set: { dataRetentionEnabled: true, dataRetentionApplicantsMonths: 12 } });
  });
  beforeEach(() => {
    storageDelete.mockReset().mockResolvedValue(undefined);
  });
  afterAll(async () => {
    await db.delete(t.documentLegalHolds).where(eq(t.documentLegalHolds.workspaceId, fx.workspaceId));
    await fx?.cleanup();
  });

  async function addPerson(offerStatus: "declined" | "accepted" = "declined") {
    const [candidate] = await db
      .insert(t.candidates)
      .values({ workspaceId: fx.workspaceId, firstName: "Maria", lastName: "Delgado", email: `${randomUUID()}@example.test`, updatedAt: LONG_AGO })
      .returning();
    const [application] = await db
      .insert(t.applications)
      .values({ workspaceId: fx.workspaceId, candidateId: candidate!.id, jobId: fx.jobId, currentStageId: fx.stages.rejected!.id, status: "rejected", updatedAt: LONG_AGO })
      .returning();
    const [offer] = await db
      .insert(t.offers)
      .values({ workspaceId: fx.workspaceId, applicationId: application!.id, candidateId: candidate!.id, jobId: fx.jobId, status: offerStatus, title: "Engineer", createdById: fx.userId })
      .returning();
    return { id: candidate!.id, offerId: offer!.id };
  }
  type Person = Awaited<ReturnType<typeof addPerson>>;

  /** A letter as the native channel files it: under the offer and nothing else. */
  async function addLetter(person: Person, type: LetterType, values: Partial<typeof t.documents.$inferInsert> = {}) {
    const key = `workspaces/${fx.workspaceId}/offers/${randomUUID()}.pdf`;
    const [document] = await db
      .insert(t.documents)
      .values({
        workspaceId: fx.workspaceId,
        name: "Offer for Maria Delgado, 50k.pdf",
        originalName: "Offer.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1,
        checksum: "c",
        storageKey: key,
        createdAt: LONG_AGO,
        ...values,
      })
      .returning();
    await db.insert(t.documentVersions).values({ workspaceId: fx.workspaceId, documentId: document!.id, versionNumber: 1, storageKey: key, sizeBytes: 1, checksum: "c" });
    await db.insert(t.documentAssociations).values({ workspaceId: fx.workspaceId, documentId: document!.id, targetType: type, targetId: person.offerId });
    return { id: document!.id, key };
  }

  /**
   * A replaced native request: the letter's pointers are cleared and the
   * envelope never held a document id, so only the submission id links them.
   */
  async function addReplacedSignature(person: Person, documentId: string) {
    const [envelope] = await db
      .insert(t.signatureEnvelopes)
      .values({ workspaceId: fx.workspaceId, provider: "native", providerEnvelopeId: `native:${documentId}`, kind: "offer", status: "voided", offerId: person.offerId, voidReason: "terms_changed" })
      .returning();
    await db.insert(t.signatureRecipients).values({
      workspaceId: fx.workspaceId,
      envelopeId: envelope!.id,
      providerRecipientId: "1",
      email: "signer@example.test",
      name: "Signer",
      status: "signed",
      signedAt: LONG_AGO,
    });
  }

  const anonymize = (person: Person) => anonymizeCandidateForRetention(person.id, fx.workspaceId, 12);
  const left = async (letters: Array<{ id: string }>) =>
    (await db.select({ id: t.documents.id }).from(t.documents).where(inArray(t.documents.id, letters.map((letter) => letter.id)))).map((row) => row.id);
  const erasedFiles = () => storageDelete.mock.calls.map(([key]) => key);

  it("does not let a role limited to the job open a letter it could not open before", async () => {
    const person = await addPerson();
    const scoped = `scoped-${randomUUID().slice(0, 6)}`;
    await db.insert(t.customRoles).values({
      workspaceId: fx.workspaceId,
      key: scoped,
      name: "Scoped",
      permissions: ["documents:read"],
      scope: { jobAccess: "assigned", departments: [], regions: [] },
    });
    const member = await addMember(fx.workspaceId, scoped, "scoped");
    await db.insert(t.jobHiringTeam).values({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId: member, role: "recruiter" });
    const actor = { workspaceId: fx.workspaceId, userId: member, permissions: ["documents:read" as const], scope: { jobAccess: "assigned" as const, departments: [], regions: [] } };

    const visible = await visibleAssociationTargets(actor, [
      { targetType: "offer", targetId: person.offerId },
      { targetType: "offer_letter", targetId: person.offerId },
      { targetType: "offer_letter_superseded", targetId: person.offerId },
    ]);

    expect([...visible]).toEqual([`offer:${person.offerId}`]);
    await removeUsers([member]);
  });

  it("erases unsigned letters, current and replaced, with their files", async () => {
    const person = await addPerson();
    const letters = [await addLetter(person, "offer_letter"), await addLetter(person, "offer_letter_superseded")];

    expect(await anonymize(person)).toBe("anonymized");

    expect(await left(letters)).toEqual([]);
    expect(erasedFiles()).toEqual(expect.arrayContaining(letters.map((letter) => letter.key)));
  });

  it("keeps a signed letter, and a replaced one somebody had signed", async () => {
    const person = await addPerson();
    const signed = await addLetter(person, "offer_letter", { signatureStatus: "signed" });
    const signedReplaced = await addLetter(person, "offer_letter_superseded", { signatureStatus: "signed" });
    const partly = await addLetter(person, "offer_letter_superseded");
    await addReplacedSignature(person, partly.id);

    expect(await anonymize(person)).toBe("anonymized");

    expect((await left([signed, signedReplaced, partly])).sort()).toEqual([signed.id, signedReplaced.id, partly.id].sort());
    for (const letter of [signed, signedReplaced, partly]) expect(erasedFiles()).not.toContain(letter.key);
  });

  it("keeps the letter of an accepted offer, not the unsigned one it replaced", async () => {
    const person = await addPerson("accepted");
    const current = await addLetter(person, "offer_letter");
    const replaced = await addLetter(person, "offer_letter_superseded");

    expect(await anonymize(person)).toBe("anonymized");

    expect(await left([current, replaced])).toEqual([current.id]);
    expect(erasedFiles()).toContain(replaced.key);
  });

  it.each(["offer_letter", "offer_letter_superseded"] as const)("leaves a person alone while a %s is under legal hold", async (type) => {
    const person = await addPerson();
    const letter = await addLetter(person, type);
    await db.insert(t.documentLegalHolds).values({ workspaceId: fx.workspaceId, documentId: letter.id, reason: "dispute" });

    expect((await findDueCandidatesForRetention(1000)).map((row) => row.id)).not.toContain(person.id);
    expect(await anonymize(person)).toBe("skipped_legal_hold");
    expect(await left([letter])).toEqual([letter.id]);
  });

  it("cleans the letters of a person anonymized before, on the next pass after the upgrade", async () => {
    const person = await addPerson();
    const letter = await addLetter(person, "offer_letter");
    await db.update(t.candidates).set({ anonymizedAt: new Date(Date.now() - 3_600_000), firstName: "Redacted", lastName: "Candidate" }).where(eq(t.candidates.id, person.id));
    await db.insert(t.activityEvents).values({
      workspaceId: fx.workspaceId,
      entityType: "candidate",
      entityId: person.id,
      type: "candidate.anonymized",
      metadata: { reason: "data_retention", redactionVersion: 4, settled: true },
    });

    expect((await findAnonymizedCandidatesToClean(1000)).map((row) => row.id)).toContain(person.id);
    expect(await cleanAnonymizedCandidate(person.id, fx.workspaceId)).toBe("cleaned");

    expect(await left([letter])).toEqual([]);
    expect(erasedFiles()).toContain(letter.key);
  });

  it("erases the letters when a person is deleted for good", async () => {
    const person = await addPerson();
    const letters = [await addLetter(person, "offer_letter"), await addLetter(person, "offer_letter_superseded")];
    // Also filed for the whole workspace: not theirs to take along.
    const shared = await addLetter(person, "offer_letter");
    await db.insert(t.documentAssociations).values({ workspaceId: fx.workspaceId, documentId: shared.id, targetType: "workspace", targetId: null });
    await db.update(t.candidates).set({ deletedAt: new Date() }).where(eq(t.candidates.id, person.id));

    expect(await permanentlyDeleteCandidate(person.id, fx.userId, fx.workspaceId)).toMatchObject({ ok: true });

    expect(await left([...letters, shared])).toEqual([shared.id]);
    expect(erasedFiles()).toEqual(expect.arrayContaining(letters.map((letter) => letter.key)));
    expect(erasedFiles()).not.toContain(shared.key);
  });

  it.each(["completed", "declined", "sent"] as const)("deletes a person with a native request that is %s", async (status) => {
    const person = await addPerson();
    const letter = await addLetter(person, "offer_letter");
    const [envelope] = await db
      .insert(t.signatureEnvelopes)
      .values({ workspaceId: fx.workspaceId, provider: "native", providerEnvelopeId: `native:${letter.id}`, kind: "offer", status, offerId: person.offerId, documentId: letter.id })
      .returning();
    await db.update(t.offers).set({ signatureEnvelopeRefId: envelope!.id }).where(eq(t.offers.id, person.offerId));
    await db.update(t.candidates).set({ deletedAt: new Date() }).where(eq(t.candidates.id, person.id));

    expect(await permanentlyDeleteCandidate(person.id, "system", fx.workspaceId)).toMatchObject({ ok: true });
    expect(await left([letter])).toEqual([]);
    expect(erasedFiles()).toContain(letter.key);
  });

  it("erases no file when DocuSeal cannot be reached and the deletion is refused", async () => {
    const person = await addPerson();
    const letter = await addLetter(person, "offer_letter");
    const [envelope] = await db
      .insert(t.signatureEnvelopes)
      .values({ workspaceId: fx.workspaceId, provider: "docuseal", providerEnvelopeId: randomUUID(), kind: "offer", status: "sent", offerId: person.offerId })
      .returning();
    await db.update(t.offers).set({ signatureEnvelopeRefId: envelope!.id }).where(eq(t.offers.id, person.offerId));
    await db.update(t.candidates).set({ deletedAt: new Date() }).where(eq(t.candidates.id, person.id));

    // No DocuSeal connection in this workspace.
    expect(await permanentlyDeleteCandidate(person.id, "system", fx.workspaceId)).toMatchObject({ ok: false });
    expect(await left([letter])).toHaveLength(1);
    expect(erasedFiles()).not.toContain(letter.key);
  });

  it("does not delete a person whose offer letter is under legal hold", async () => {
    const person = await addPerson();
    const letter = await addLetter(person, "offer_letter");
    await db.insert(t.documentLegalHolds).values({ workspaceId: fx.workspaceId, documentId: letter.id, reason: "dispute" });
    await db.update(t.candidates).set({ deletedAt: new Date() }).where(eq(t.candidates.id, person.id));

    expect(await permanentlyDeleteCandidate(person.id, fx.userId, fx.workspaceId)).toMatchObject({ ok: false, legalHold: true });
    expect(await left([letter])).toEqual([letter.id]);
  });
});
