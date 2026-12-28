import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, sql } from "drizzle-orm";

import * as t from "@harly/db";
import { db } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const storageDelete = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({ storage: { delete: storageDelete } }));
vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});

import { persistConversation } from "@/features/ai-chat/data";

import {
  anonymizeCandidateForRetention,
  cleanAnonymizedCandidate,
  findAnonymizedCandidatesToClean,
} from "./retention";
import { findCandidatePayloads } from "./retention-copies";
import { isRemoved } from "./retention-chats";

const LONG_AGO = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);

describe.skipIf(!runPipelineIntegration)("retention: evidence, chats and concurrency (database)", { timeout: 60_000 }, () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });
  beforeEach(() => {
    storageDelete.mockReset().mockResolvedValue(undefined);
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  async function addCandidate(firstName = "Maria", lastName = "Delgado") {
    const [candidate] = await db
      .insert(t.candidates)
      .values({
        workspaceId: fx.workspaceId,
        firstName,
        lastName,
        email: `${randomUUID()}@example.test`,
        updatedAt: LONG_AGO,
      })
      .returning();
    const [application] = await db
      .insert(t.applications)
      .values({
        workspaceId: fx.workspaceId,
        candidateId: candidate!.id,
        jobId: fx.jobId,
        currentStageId: fx.stages.rejected!.id,
        status: "rejected",
        updatedAt: LONG_AGO,
      })
      .returning();
    return { id: candidate!.id, email: candidate!.email, applicationId: application!.id };
  }
  type Person = Awaited<ReturnType<typeof addCandidate>>;

  const anonymize = (person: Person) => anonymizeCandidateForRetention(person.id, fx.workspaceId, 12);

  async function addDocument(
    target: { type: "candidate" | "offer"; id: string },
    values: Partial<typeof t.documents.$inferInsert> = {},
  ) {
    const storageKey = `workspaces/${fx.workspaceId}/documents/${randomUUID()}`;
    const [document] = await db
      .insert(t.documents)
      .values({
        workspaceId: fx.workspaceId,
        name: "Maria Delgado contract",
        originalName: "Maria Delgado.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1,
        checksum: "c",
        storageKey,
        ...values,
      })
      .returning();
    await db.insert(t.documentAssociations).values({
      workspaceId: fx.workspaceId,
      documentId: document!.id,
      targetType: target.type,
      targetId: target.id,
    });
    await db.insert(t.documentVersions).values({
      workspaceId: fx.workspaceId,
      documentId: document!.id,
      versionNumber: 1,
      storageKey,
      sizeBytes: 1,
      checksum: "c",
    });
    return { id: document!.id, key: storageKey };
  }

  async function addEnvelope(documentId: string, status: string, signers: Array<{ status: string; signed?: boolean }>) {
    const [envelope] = await db
      .insert(t.signatureEnvelopes)
      .values({ workspaceId: fx.workspaceId, provider: "native", providerEnvelopeId: randomUUID(), status, documentId })
      .returning();
    for (const [index, signer] of signers.entries()) {
      await db.insert(t.signatureRecipients).values({
        workspaceId: fx.workspaceId,
        envelopeId: envelope!.id,
        providerRecipientId: String(index),
        email: "signer@example.test",
        name: "Signer",
        status: signer.status,
        signedAt: signer.signed ? LONG_AGO : null,
        viewedAt: signer.status === "sent" ? LONG_AGO : null,
      });
    }
    return envelope!.id;
  }

  async function addOffer(person: Person, status: "accepted" | "declined") {
    const [offer] = await db
      .insert(t.offers)
      .values({
        workspaceId: fx.workspaceId,
        applicationId: person.applicationId,
        candidateId: person.id,
        jobId: fx.jobId,
        status,
        title: "Engineer",
        createdById: fx.userId,
      })
      .returning();
    return offer!.id;
  }

  it("erases unsigned documents and keeps every signed one with its files", async () => {
    const person = await addCandidate();
    const own = { type: "candidate" as const, id: person.id };
    const doc = async (
      signatureStatus: string,
      envelope?: [string, Array<{ status: string; signed?: boolean }>],
      values: Partial<typeof t.documents.$inferInsert> = {},
    ) => {
      const document = await addDocument(own, { signatureStatus, ...values });
      const envelopeId = envelope ? await addEnvelope(document.id, envelope[0], envelope[1]) : null;
      return { ...document, envelopeId };
    };
    const signed = { status: "signed", signed: true };
    const erased = {
      draft: await doc("unsigned"),
      sent: await doc("pending", ["sent", [{ status: "sent" }]]),
      declined: await doc("declined", ["declined", [{ status: "declined" }]]),
      voided: await doc("unsigned", ["voided", [{ status: "voided" }]]),
      expired: await doc("expired", ["expired", [{ status: "expired" }]]),
    };
    const kept = {
      partial: await doc("pending", ["sent", [signed, { status: "sent" }]]),
      completed: await doc("signed", ["completed", [signed]]),
      declinedAfter: await doc("declined", ["declined", [signed, { status: "declined" }]]),
      voidedAfter: await doc("unsigned", ["voided", [signed, { status: "voided" }]]),
      expiredAfter: await doc("expired", ["expired", [signed, { status: "expired" }]]),
      manual: await doc("signed", undefined, { manualSignedAt: LONG_AGO, manualSignedById: fx.userId }),
      accepted: await addDocument({ type: "offer", id: await addOffer(person, "accepted") }),
      docusealPartial: await doc("pending", ["sent", [{ status: "sent" }]]),
    };
    await db.insert(t.signatureEvents).values({
      workspaceId: fx.workspaceId,
      envelopeId: kept.docusealPartial.envelopeId!,
      eventKey: randomUUID(),
      eventType: "form.completed",
      payload: {},
    });
    const declinedLetter = await addDocument({ type: "offer", id: await addOffer(person, "declined") });
    // A file also attached to the workspace is not theirs just because an offer lists it.
    const shared = await addDocument({ type: "offer", id: await addOffer(person, "declined") });
    await db.insert(t.documentAssociations).values({ workspaceId: fx.workspaceId, documentId: shared.id, targetType: "workspace", targetId: null });
    const certificate = `workspaces/${fx.workspaceId}/documents/certificate-${randomUUID()}`;
    await db.insert(t.signatureArtifacts).values({
      workspaceId: fx.workspaceId,
      envelopeId: kept.completed.envelopeId!,
      kind: "completion_certificate",
      storageKey: certificate,
      mimeType: "application/pdf",
      sizeBytes: 1,
      checksum: "c",
    });
    // A saved signature that a kept document's artifact still points at is not erased.
    await db.insert(t.savedSignatures).values({
      workspaceId: fx.workspaceId,
      ownerType: "candidate",
      ownerId: person.id,
      storageKey: certificate,
      mimeType: "image/png",
      sizeBytes: 1,
      checksum: "c",
    });

    expect(await anonymize(person)).toBe("anonymized");

    const rows = await db.select().from(t.documents).where(eq(t.documents.workspaceId, fx.workspaceId));
    const remaining = new Map(rows.map((row) => [row.id, row]));
    const names = (group: Record<string, { id: string }>) =>
      Object.entries(group).filter(([, value]) => remaining.has(value.id)).map(([name]) => name);
    expect(names({ ...erased, declinedLetter })).toEqual([]);
    expect(names({ ...kept, shared })).toEqual([...Object.keys(kept), "shared"]);

    const gone = storageDelete.mock.calls.map(([key]) => key as string);
    for (const value of Object.values(kept)) {
      expect(gone).not.toContain(value.key);
      expect(remaining.get(value.id)).toMatchObject({ name: "Retained document", originalName: "retained-document.pdf", checksum: "c" });
      expect(await db.select().from(t.documentVersions).where(eq(t.documentVersions.documentId, value.id))).toHaveLength(1);
    }
    expect(gone).not.toContain(certificate);
    expect(gone).not.toContain(shared.key);
    for (const value of [...Object.values(erased), declinedLetter]) expect(gone).toContain(value.key);
    expect(remaining.get(shared.id)?.name).toBe("Maria Delgado contract");

    // Nobody is still asked to sign, and what was signed stays signed.
    const recipients = await db.select().from(t.signatureRecipients).where(eq(t.signatureRecipients.envelopeId, kept.partial.envelopeId!));
    expect(recipients.map((row) => row.status).sort()).toEqual(["signed", "voided"]);

    const [event] = await db
      .select({ metadata: t.activityEvents.metadata })
      .from(t.activityEvents)
      .where(and(eq(t.activityEvents.entityId, person.id), eq(t.activityEvents.type, "candidate.anonymized")));
    expect(event!.metadata).toMatchObject({
      documentsDeleted: 6,
      documentsRetained: 8,
      retainedReasons: { partially_signed: 5, signed: 1, manual_attestation: 1, accepted_offer: 1 },
    });
  });

  const user = (text: string) => ({ role: "user", parts: [{ type: "text", text }] });
  const says = (text: string) => ({ role: "assistant", parts: [{ type: "text", text }] });

  async function addChat(people: Person[], messages: Array<{ role: string; parts: unknown[] }>, title: string) {
    const [conversation] = await db
      .insert(t.aiConversations)
      .values({ workspaceId: fx.workspaceId, userId: fx.userId, title })
      .returning();
    const id = conversation!.id;
    await db.insert(t.aiConversationCandidates).values(people.map((person) => ({ conversationId: id, candidateId: person.id })));
    await db.insert(t.aiMessages).values(messages.map((message) => ({ workspaceId: fx.workspaceId, conversationId: id, ...message })));
    return id;
  }

  const chat = (id: string) =>
    db
      .select({ role: t.aiMessages.role, parts: t.aiMessages.parts, createdAt: t.aiMessages.createdAt })
      .from(t.aiMessages)
      .where(eq(t.aiMessages.conversationId, id))
      .orderBy(asc(t.aiMessages.createdAt));

  it("removes from a shared chat only what may concern them", async () => {
    const person = await addCandidate("Maria", "Delgado");
    const other = await addCandidate("Tomas", "Ferreira");
    const conversation = [
      user("How is Tomas Ferreira doing?"),
      says("Tomas Ferreira is in the interview stage."),
      user("and what about maría delgado?"),
      {
        role: "assistant",
        parts: [
          { type: "tool-candidateProfile", toolCallId: "c1", state: "output-available", input: { candidateId: person.id }, output: { name: "Maria Delgado" } },
          { type: "text", text: "She asked for 50k." },
        ],
      },
      user("is that too much?"),
      says("It is above the band."),
      user("Back to Ferreira: draft a note"),
      says("Note drafted for him."),
      user("compare both"),
      says("Delgado is stronger than Ferreira."),
    ];
    const id = await addChat([person, other], conversation, "How is Tomas Ferreira doing?");
    const alone = await addChat([person], [user("Summarise this candidate")], "Summarise");
    const before = await chat(id);

    expect(await anonymize(person)).toBe("anonymized");

    const after = await chat(id);
    expect(after.map((row) => row.role)).toEqual(conversation.map((message) => message.role));
    expect(after.map(isRemoved)).toEqual([false, false, true, true, true, true, false, false, true, true]);
    for (const [index, row] of after.entries()) {
      if (!isRemoved(row)) expect(row.parts).toEqual(conversation[index]!.parts);
      expect(Math.abs(row.createdAt.getTime() - before[index]!.createdAt.getTime())).toBeLessThan(5);
      // No tool call is left without its result.
      expect(JSON.stringify(row.parts)).not.toContain("input-available");
    }
    expect(JSON.stringify(after)).not.toMatch(/delgado|maria|maría|50k/i);
    expect(await db.select().from(t.aiConversationCandidates).where(eq(t.aiConversationCandidates.conversationId, id))).toEqual([
      expect.objectContaining({ candidateId: other.id }),
    ]);
    expect(await db.select().from(t.aiConversations).where(eq(t.aiConversations.id, alone))).toEqual([]);

    // A tab left open sends the old history back; it is not stored again.
    await persistConversation({
      conversationId: id,
      workspaceId: fx.workspaceId,
      userId: fx.userId,
      mentionedCandidateIds: [person.id, other.id],
      messages: conversation,
    });
    const saved = await chat(id);
    expect(JSON.stringify(saved)).not.toMatch(/delgado|maria|maría|50k/i);
    expect(JSON.stringify(saved)).toContain("Tomas Ferreira is in the interview stage.");
  });

  it("keeps a chat about others that never recorded who it was about", async () => {
    const person = await addCandidate("Maria", "Delgado");
    const other = await addCandidate("Tomas", "Ferreira");
    const id = await addChat(
      [person],
      [
        { role: "user", parts: [{ type: "text", text: "How is Tomas Ferreira doing?" }] },
        {
          role: "assistant",
          parts: [
            { type: "tool-candidateProfile", toolCallId: "c1", state: "output-available", input: { candidateId: other.id }, output: { name: "Tomas Ferreira" } },
          ],
        },
        user("and Maria Delgado?"),
        says("Maria Delgado is waiting."),
      ],
      "Candidates",
    );

    expect(await anonymize(person)).toBe("anonymized");

    const after = await chat(id);
    expect(after.map(isRemoved)).toEqual([false, false, true, true]);
    expect(JSON.stringify(after)).not.toMatch(/delgado|maria/i);
  });

  it("keeps a label other candidates share, and everything that names it", async () => {
    const person = await addCandidate();
    const other = await addCandidate("Tomas", "Ferreira");
    const elsewhere = await createPipelineFixture();
    try {
      const [theirs] = await db
        .insert(t.candidates)
        .values({ workspaceId: elsewhere.workspaceId, firstName: "A", lastName: "B", email: `${randomUUID()}@example.test` })
        .returning();
      await db.insert(t.candidateTags).values([
        { workspaceId: fx.workspaceId, candidateId: person.id, label: "Senior" },
        { workspaceId: fx.workspaceId, candidateId: other.id, label: "Senior" },
        { workspaceId: elsewhere.workspaceId, candidateId: theirs!.id, label: "Senior" },
      ]);
      await db.insert(t.savedViews).values({ workspaceId: fx.workspaceId, userId: fx.userId, surface: "candidates", name: "Senior", query: "tag=Senior" });
      await db.insert(t.workflowDefinitions).values({ workspaceId: fx.workspaceId, name: "Tag", triggerEvent: "candidate.created", trigger: {}, conditions: [{ tag: "Senior" }], actions: [], createdById: fx.userId });
      // Only the workspaces of this test: others are written while it runs.
      const others = () =>
        db.execute(sql`
          select to_jsonb(r)::text as row from (
            select to_jsonb(c) as c from candidate_tags c where candidate_id <> ${person.id}
              and workspace_id in (${fx.workspaceId}, ${elsewhere.workspaceId})
            union all select to_jsonb(v) from saved_views v where workspace_id in (${fx.workspaceId}, ${elsewhere.workspaceId})
            union all select to_jsonb(w) from workflow_definitions w where workspace_id = ${fx.workspaceId}
          ) r order by 1`);
      const before = await others();

      expect(await anonymize(person)).toBe("anonymized");

      expect(await others()).toEqual(before);
      expect(await db.select().from(t.candidateTags).where(eq(t.candidateTags.candidateId, person.id))).toEqual([]);
    } finally {
      await elsewhere.cleanup();
    }
  });

  async function addRun(triggerPayload: Record<string, unknown>, values: Record<string, unknown> = {}) {
    const [workflow] = await db
      .insert(t.workflowDefinitions)
      .values({ workspaceId: fx.workspaceId, name: "w", triggerEvent: "x", trigger: {}, conditions: [], actions: [], createdById: fx.userId })
      .returning();
    const [run] = await db
      .insert(t.workflowRuns)
      // Not due: another suite's worker on this database must not claim it.
      .values({ workspaceId: fx.workspaceId, workflowId: workflow!.id, triggerEvent: "x", triggerPayload, nextAttemptAt: new Date(Date.now() + 86_400_000), ...values })
      .returning();
    return run!.id;
  }
  const run = async (id: string) => (await db.select().from(t.workflowRuns).where(eq(t.workflowRuns.id, id)))[0]!;

  it("clears a webhook run found only by address, and only their part of a shared one", async () => {
    const person = await addCandidate();
    const other = await addCandidate("Tomas", "Ferreira");
    const inbound = await addRun({ payload: { email: person.email.toUpperCase(), name: "Maria" } });
    const shared = await addRun(
      { items: [{ candidateId: person.id, name: "Maria" }, { candidateId: other.id, name: "Tomas" }] },
      { status: "running" },
    );

    expect(await anonymize(person)).toBe("anonymized");

    expect(await run(inbound)).toMatchObject({ triggerPayload: {}, status: "cancelled" });
    expect(await run(shared)).toMatchObject({
      status: "running",
      triggerPayload: { items: [{}, { candidateId: other.id, name: "Tomas" }] },
    });
  });

  it("waits for a run that is executing, then clears it", async () => {
    const person = await addCandidate();
    const runId = await addRun(
      { applicationId: person.applicationId },
      { status: "running", lockedBy: "worker", lockedAt: new Date() },
    );

    expect(await anonymize(person)).toBe("skipped_blocking_status");
    expect((await run(runId)).triggerPayload).toEqual({ applicationId: person.applicationId });
    expect(storageDelete).not.toHaveBeenCalled();

    await db.update(t.workflowRuns).set({ status: "succeeded", lockedBy: null, lockedAt: null }).where(eq(t.workflowRuns.id, runId));
    expect(await anonymize(person)).toBe("anonymized");
    expect((await run(runId)).triggerPayload).toEqual({});
  });

  it("finds what was written between the batch search and the transaction", async () => {
    const person = await addCandidate();
    const found = await findCandidatePayloads([{ candidateId: person.id, workspaceId: fx.workspaceId }]);
    const late = await addRun({ applicationId: person.applicationId }, { status: "running" });

    expect(await anonymizeCandidateForRetention(person.id, fx.workspaceId, 12, found.get(person.id))).toBe("anonymized");
    expect(await run(late)).toMatchObject({ triggerPayload: {}, status: "cancelled" });
  });

  it("anonymizes once when two cron runs overlap", async () => {
    const person = await addCandidate();
    await addDocument({ type: "candidate", id: person.id });

    const outcomes = await Promise.all([anonymize(person), anonymize(person)]);
    expect(outcomes.sort()).toEqual(["anonymized", "failed"]);
    expect(storageDelete).toHaveBeenCalledTimes(1);
    const events = await db.select().from(t.activityEvents).where(eq(t.activityEvents.entityId, person.id));
    expect(events.filter((event) => event.type === "candidate.anonymized")).toHaveLength(1);
  });

  it("backs off, files untouched, when an application arrives first", async () => {
    const person = await addCandidate();
    await addDocument({ type: "candidate", id: person.id });
    const job = await fx.addJob();
    let pending: Promise<string> | undefined;
    await db.transaction(async (tx) => {
      await tx.insert(t.applications).values({
        workspaceId: fx.workspaceId,
        candidateId: person.id,
        jobId: job.jobId,
        currentStageId: job.stages.applied!.id,
        status: "active",
      });
      // Starts while the application is not committed yet.
      pending = anonymize(person);
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    expect(await pending).toBe("skipped_blocking_status");
    expect(storageDelete).not.toHaveBeenCalled();
  });

  it("goes over a new anonymization once more, for what was still being written", async () => {
    const person = await addCandidate();
    expect(await anonymize(person)).toBe("anonymized");
    const pending = async () => (await findAnonymizedCandidatesToClean(1000)).map((row) => row.id);
    expect(await pending()).not.toContain(person.id);

    // A message and a run that were on their way.
    await db.insert(t.candidateMessages).values({ workspaceId: fx.workspaceId, candidateId: person.id, toEmail: "x@example.test", subject: "Maria", body: "Maria" });
    const late = await addRun({ candidateId: person.id });
    await db.update(t.candidates).set({ anonymizedAt: new Date(Date.now() - 11 * 60_000) }).where(eq(t.candidates.id, person.id));

    expect(await pending()).toContain(person.id);
    expect(await cleanAnonymizedCandidate(person.id, fx.workspaceId)).toBe("cleaned");
    expect(await db.select().from(t.candidateMessages).where(eq(t.candidateMessages.candidateId, person.id))).toEqual([]);
    expect((await run(late)).triggerPayload).toEqual({});
    expect(await pending()).not.toContain(person.id);
  });
});
