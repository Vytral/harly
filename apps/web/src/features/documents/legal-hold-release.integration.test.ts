import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";

import * as t from "@harly/db";
import { db } from "@harly/db";

import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));
const storageDelete = vi.hoisted(() => vi.fn());

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: ctx.workspaceId, name: "Holds", slug: "holds" },
    user: { id: ctx.userId, email: "holds@example.test", name: "Holds", image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  })),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));
vi.mock("@/lib/storage", () => ({ storage: { delete: storageDelete } }));
vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), child: () => logger };
  return { createLogger: () => logger, getServerLogger: () => logger };
});
vi.mock("@/server/cron-auth", () => ({
  authorizeCron: vi.fn(async () => ({ ok: true, release: async () => {} })),
}));

import { POST as runDeletions } from "@/app/api/cron/candidate-deletions/route";
import { POST as runRetention } from "@/app/api/cron/retention-enforcement/route";
import { permanentlyDeleteCandidate } from "@/features/candidates/data";
import { anonymizeCandidateForRetention, findDueCandidatesForRetention } from "@/features/candidates/retention";
import { detachLiftedHolds } from "@/features/candidates/retention-holds";
import { buildCandidateDataExport } from "@/features/privacy/candidate-export";

import {
  deleteDocument,
  placeDocumentLegalHold,
  previewLegalHoldRelease,
  releaseDocumentLegalHold,
  resumeLegalHoldRetention,
} from "./actions";
import { listHoldsAwaitingRetention, listHoldsOfRemovedDocuments } from "./legal-hold-awaiting";
import type { LegalHoldConsequences } from "./shared";

const LONG_AGO = new Date(Date.now() - 800 * 24 * 60 * 60 * 1000);
const HOUR = 60 * 60 * 1000;

describe.skipIf(!runPipelineIntegration)("lifting a legal hold (database)", { timeout: 120_000 }, () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  let admin: string;
  let viewerKey: string;
  let scopedKey: string;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    admin = await addMember(fx.workspaceId, "admin", "admin");
    viewerKey = `viewer-${randomUUID().slice(0, 6)}`;
    scopedKey = `scoped-${randomUUID().slice(0, 6)}`;
    await db.insert(t.customRoles).values([
      {
        workspaceId: fx.workspaceId,
        key: viewerKey,
        name: "Reads documents",
        permissions: ["documents:read", "candidates:view"],
        scope: { jobAccess: "all", departments: [], regions: [] },
      },
      {
        workspaceId: fx.workspaceId,
        key: scopedKey,
        name: "Manages documents, assigned jobs",
        permissions: ["documents:read", "documents:manage", "candidates:view"],
        scope: { jobAccess: "assigned", departments: [], regions: [] },
      },
    ]);
    await db.insert(t.workspaceSettings).values({
      organizationId: fx.workspaceId,
      dataRetentionEnabled: true,
      dataRetentionApplicantsMonths: 12,
    });
  });
  beforeEach(async () => {
    storageDelete.mockReset().mockResolvedValue(undefined);
    actAs(admin, "admin");
    await policy({ dataRetentionEnabled: true, dataRetentionApplicantsMonths: 12 });
  });
  afterAll(async () => {
    for (const workspace of [fx, other]) {
      await db.delete(t.documentLegalHolds).where(eq(t.documentLegalHolds.workspaceId, workspace.workspaceId));
      await workspace.cleanup();
    }
    await removeUsers([admin]);
  });

  function actAs(userId: string, roleKey: string, workspaceId = fx.workspaceId) {
    Object.assign(ctx, { userId, roleKey, workspaceId });
  }

  const policy = (values: Partial<typeof t.workspaceSettings.$inferInsert>) =>
    db.update(t.workspaceSettings).set(values).where(eq(t.workspaceSettings.organizationId, fx.workspaceId));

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
    return candidate!.id;
  }

  async function addDocument(
    candidateIds: string[],
    values: Partial<typeof t.documents.$inferInsert> = {},
  ) {
    const [document] = await db
      .insert(t.documents)
      .values({
        workspaceId: fx.workspaceId,
        name: "Resume",
        originalName: "resume.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1,
        checksum: "c",
        storageKey: `workspaces/${fx.workspaceId}/documents/${randomUUID()}`,
        ownerId: admin,
        createdById: admin,
        createdAt: LONG_AGO,
        ...values,
      })
      .returning();
    for (const candidateId of candidateIds) {
      await db.insert(t.documentAssociations).values({
        workspaceId: fx.workspaceId,
        documentId: document!.id,
        targetType: "candidate",
        targetId: candidateId,
      });
    }
    return document!.id;
  }

  async function place(documentId: string, reason = "Open dispute") {
    expect(await placeDocumentLegalHold({ documentId, reason })).toEqual({ ok: true });
    const holds = await db
      .select({ id: t.documentLegalHolds.id })
      .from(t.documentLegalHolds)
      .where(and(eq(t.documentLegalHolds.documentId, documentId), sql`${t.documentLegalHolds.releasedAt} is null`))
      .orderBy(sql`${t.documentLegalHolds.placedAt} desc`);
    return holds[0]!.id;
  }

  /** As every release before 0.7 left a hold. */
  async function releasedBeforeUpgrade(documentId: string) {
    const [hold] = await db
      .insert(t.documentLegalHolds)
      .values({
        workspaceId: fx.workspaceId,
        documentId,
        reason: "Old dispute",
        releasedById: admin,
        releasedAt: LONG_AGO,
        releaseReason: "Settled",
      })
      .returning({ id: t.documentLegalHolds.id });
    return hold!.id;
  }

  async function preview(holdId: string): Promise<LegalHoldConsequences> {
    const result = await previewLegalHoldRelease({ holdId });
    if (!result.ok) throw new Error(result.error);
    return result.consequences;
  }

  async function release(holdId: string, releaseReason = "Dispute closed") {
    const { token } = await preview(holdId);
    return releaseDocumentLegalHold({ holdId, releaseReason, token });
  }

  const holdRow = async (id: string) =>
    (await db.select().from(t.documentLegalHolds).where(eq(t.documentLegalHolds.id, id)))[0]!;

  const graceOver = (holdId: string) =>
    db
      .update(t.documentLegalHolds)
      .set({ retentionResumedAt: new Date(Date.now() - 25 * HOUR) })
      .where(eq(t.documentLegalHolds.id, holdId));

  const anonymize = (id: string) => anonymizeCandidateForRetention(id, fx.workspaceId, 12);
  const isAnonymized = async (id: string) =>
    Boolean(
      (await db.select({ at: t.candidates.anonymizedAt }).from(t.candidates).where(eq(t.candidates.id, id)))[0]?.at,
    );
  const documentExists = async (id: string) =>
    (await db.select({ id: t.documents.id }).from(t.documents).where(eq(t.documents.id, id))).length > 0;
  const isDue = async (id: string) =>
    (await findDueCandidatesForRetention(500)).some((row) => row.id === id);

  describe("with the real retention job", () => {
    it("anonymizes only after the delay, and keeps the record of the hold", async () => {
      const person = await addCandidate();
      const resume = await addDocument([person]);
      const holdId = await place(resume, "Audit of the Berlin office");

      const shown = await preview(holdId);
      expect(shown.people).toMatchObject([
        { candidateId: person, willHappen: true, pastPeriod: true, thisDocument: "erased", documentsErased: 1 },
      ]);
      expect(new Date(shown.earliestAt).getTime()).toBeGreaterThan(Date.now() + 23 * HOUR);
      expect(await release(holdId)).toMatchObject({ ok: true });

      await runRetention({} as never);
      expect(await isAnonymized(person)).toBe(false);

      await graceOver(holdId);
      await runRetention({} as never);
      expect(await isAnonymized(person)).toBe(true);
      expect(await documentExists(resume)).toBe(false);
      expect(await holdRow(holdId)).toMatchObject({
        documentId: null,
        reason: "Audit of the Berlin office",
        releaseReason: "Dispute closed",
        releasedById: admin,
        retentionResumedById: admin,
      });
      const activity = await db.select().from(t.activityEvents).where(eq(t.activityEvents.entityId, resume));
      expect(activity.map((row) => row.type)).toContain("document.legal_hold_released");
      expect(activity.find((row) => row.type === "document.legal_hold_released")).toMatchObject({
        actorId: admin,
        metadata: { holdId },
      });
    });

    it("takes the person's name out of the reasons that stay", async () => {
      const person = await addCandidate();
      const contract = await addDocument([person], { signatureStatus: "signed" });
      const holdId = await place(contract, "Delgado against the company");
      await release(holdId, "Maria withdrew");
      await graceOver(holdId);
      expect(await anonymize(person)).toBe("anonymized");
      expect(await holdRow(holdId)).toMatchObject({
        documentId: contract,
        reason: "Redacted",
        releaseReason: "Redacted",
        releasedById: admin,
      });
    });

    it("keeps what is protected without any hold", async () => {
      const person = await addCandidate();
      const signed = await addDocument([person], { signatureStatus: "signed" });
      const manual = await addDocument([person], { manualSignedAt: new Date(), manualSignedById: admin });
      const resume = await addDocument([person]);
      const holds = [await place(signed), await place(manual), await place(resume)];
      const shown = await preview(holds[0]!);
      expect(shown.people[0]).toMatchObject({
        thisDocument: "kept",
        thisDocumentReason: "signed",
        documentsKept: 2,
        documentsErased: 1,
        reasons: ["otherHold"],
      });
      // A hold on another document still protects the person.
      await release(holds[0]!);
      await graceOver(holds[0]!);
      expect(await anonymize(person)).toBe("skipped_legal_hold");
      for (const holdId of holds.slice(1)) {
        await release(holdId);
        await graceOver(holdId);
      }
      expect(await anonymize(person)).toBe("anonymized");
      expect(await documentExists(signed)).toBe(true);
      expect(await documentExists(manual)).toBe(true);
      expect(await documentExists(resume)).toBe(false);
    });

    it("leaves releases made before the upgrade blocking until somebody confirms", async () => {
      const person = await addCandidate();
      const resume = await addDocument([person]);
      const holdId = await releasedBeforeUpgrade(resume);

      expect(await isDue(person)).toBe(false);
      await runRetention({} as never);
      expect(await isAnonymized(person)).toBe(false);
      expect(await listHoldsAwaitingRetention()).toContainEqual(
        expect.objectContaining({ holdId, documentId: resume }),
      );

      const shown = await preview(holdId);
      expect(shown.people).toMatchObject([{ candidateId: person, willHappen: true }]);
      expect(await resumeLegalHoldRetention({ holdId, token: shown.token })).toMatchObject({ ok: true });
      expect(await holdRow(holdId)).toMatchObject({ releaseReason: "Settled", retentionResumedById: admin });
      expect(await listHoldsAwaitingRetention()).not.toContainEqual(expect.objectContaining({ holdId }));
      expect(await isDue(person)).toBe(false);
      await graceOver(holdId);
      expect(await isDue(person)).toBe(true);
    });
  });

  describe("what is shown before confirming", () => {
    it("says why nothing will happen", async () => {
      const applicant = await addCandidate();
      const hired = await addCandidate();
      const pooled = await addCandidate();
      const recent = await addCandidate({ updatedAt: new Date() });
      const application = { workspaceId: fx.workspaceId, jobId: fx.jobId, currentStageId: fx.stages.applied!.id, updatedAt: LONG_AGO };
      await db.insert(t.applications).values([
        { ...application, candidateId: applicant, status: "active" },
        { ...application, candidateId: hired, status: "hired" },
      ]);
      await db.insert(t.talentConsents).values({
        workspaceId: fx.workspaceId,
        candidateId: pooled,
        purpose: "talent_pool",
        textVersion: "1",
        textHash: "h",
        locale: "en",
        grantedAt: new Date(),
        expiresAt: new Date(Date.now() + 90 * 24 * HOUR),
        source: "portal",
      });
      const shared = await addDocument([applicant, hired, pooled, recent]);
      const holdId = await place(shared);
      const byId = Object.fromEntries((await preview(holdId)).people.map((p) => [p.candidateId, p]));
      expect(byId[applicant]).toMatchObject({ willHappen: false, reasons: ["activeApplication"] });
      expect(byId[hired]).toMatchObject({ willHappen: false, reasons: ["hired"] });
      expect(byId[pooled]).toMatchObject({ willHappen: false, reasons: ["talentConsent"] });
      expect(byId[pooled]!.consentUntil).not.toBeNull();
      expect(byId[recent]).toMatchObject({ willHappen: true, pastPeriod: false });

      await policy({ dataRetentionEnabled: false });
      const off = await preview(holdId);
      expect(off.retentionEnabled).toBe(false);
      expect(off.people.find((p) => p.candidateId === recent)).toMatchObject({
        willHappen: false,
        reasons: ["retentionOff"],
      });
    });

    it("refuses a confirmation when the state has changed since", async () => {
      const person = await addCandidate({ updatedAt: new Date() });
      const resume = await addDocument([person]);
      const second = await addDocument([person]);
      const holdId = await place(resume);
      const changes = [
        () => place(second),
        () => policy({ dataRetentionApplicantsMonths: 6 }),
        () => db.update(t.candidates).set({ updatedAt: LONG_AGO }).where(eq(t.candidates.id, person)),
      ];
      for (const change of changes) {
        const { token } = await preview(holdId);
        await change();
        const result = await releaseDocumentLegalHold({ holdId, releaseReason: "Closed", token });
        expect(result).toMatchObject({ ok: false, consequences: expect.objectContaining({ holdId }) });
        expect((await holdRow(holdId)).releasedAt).toBeNull();
      }
    });

    it("counts people outside the caller's scope without naming them, and refuses", async () => {
      const person = await addCandidate();
      const resume = await addDocument([person]);
      const holdId = await place(resume);
      const scoped = await addMember(fx.workspaceId, scopedKey, "scoped");
      await db.insert(t.documentAccessRoles).values({
        workspaceId: fx.workspaceId,
        documentId: resume,
        roleKey: scopedKey,
        accessLevel: "manage",
      });
      actAs(scoped, scopedKey);
      const shown = await preview(holdId);
      expect(shown).toMatchObject({ people: [], hiddenPeople: 1, canConfirm: false });
      expect(JSON.stringify(shown)).not.toContain("Delgado");
      expect(JSON.stringify(shown)).not.toContain(person);
      expect(await releaseDocumentLegalHold({ holdId, releaseReason: "Closed", token: shown.token })).toMatchObject({
        ok: false,
      });
      expect((await holdRow(holdId)).releasedAt).toBeNull();
      await removeUsers([scoped]);
    });

    it("refuses without the permission, without a reason and from another workspace", async () => {
      const resume = await addDocument([await addCandidate()]);
      const holdId = await place(resume);
      const { token } = await preview(holdId);
      expect(await releaseDocumentLegalHold({ holdId, releaseReason: "  ", token })).toMatchObject({ ok: false });

      actAs(admin, viewerKey);
      expect(await previewLegalHoldRelease({ holdId })).toMatchObject({ ok: false });
      expect(await releaseDocumentLegalHold({ holdId, releaseReason: "Closed", token })).toMatchObject({ ok: false });

      actAs(other.userId, "owner", other.workspaceId);
      expect(await previewLegalHoldRelease({ holdId })).toMatchObject({ ok: false });
      expect(await releaseDocumentLegalHold({ holdId, releaseReason: "Closed", token })).toMatchObject({ ok: false });
      expect((await holdRow(holdId)).releasedAt).toBeNull();
    });

    it("writes the audit log without the reason", async () => {
      const resume = await addDocument([await addCandidate()]);
      const holdId = await place(resume, "Secret matter 7");
      await release(holdId, "Secret outcome 7");
      const logs = await db.select().from(t.auditLogs).where(eq(t.auditLogs.resourceId, resume));
      expect(logs.map((row) => row.action).sort()).toEqual([
        "document.legal_hold_placed",
        "document.legal_hold_released",
      ]);
      expect(logs.every((row) => row.actorId === admin)).toBe(true);
      expect(JSON.stringify(logs)).not.toMatch(/Secret/);
    });

    it("keeps hold reasons out of the candidate's own export", async () => {
      const person = await addCandidate();
      const resume = await addDocument([person]);
      await release(await place(resume, "Secret matter 8"), "Secret outcome 8");
      const exported = await buildCandidateDataExport({ workspaceId: fx.workspaceId, candidateId: person });
      expect(exported).not.toBeNull();
      expect(JSON.stringify(exported)).not.toMatch(/Secret/);
    });
  });

  describe("somebody already anonymized who awaits the clean-up", () => {
    it("is shown what the job then does: only what was there at the time", async () => {
      const anonymizedAt = new Date(Date.now() - 100 * 24 * HOUR);
      const person = await addCandidate({ anonymizedAt, firstName: "Redacted", lastName: "Candidate" });
      const older = await addDocument([person]);
      const newer = await addDocument([person], { createdAt: new Date(Date.now() - 24 * HOUR) });
      const holdId = await place(newer);

      const shown = await preview(holdId);
      expect(shown.people).toMatchObject([
        { cleanupOnly: true, willHappen: true, thisDocument: "untouched", documentsErased: 1, documentsKept: 0 },
      ]);
      await release(holdId);
      await graceOver(holdId);
      await runRetention({} as never);
      expect(await documentExists(older)).toBe(false);
      expect(await documentExists(newer)).toBe(true);
    });
  });

  describe("another hold that remains", () => {
    it("names its document only to somebody who may open it", async () => {
      const person = await addCandidate();
      const resume = await addDocument([person]);
      const second = await addDocument([person], { name: "Board minutes" });
      const holdId = await place(resume);
      await place(second);
      expect((await preview(holdId)).people[0]).toMatchObject({
        reasons: ["otherHold"],
        otherHoldDocuments: [{ id: second, name: "Board minutes" }],
        otherHoldHidden: false,
      });

      const manager = await addMember(fx.workspaceId, scopedKey, "manager");
      await db.update(t.customRoles).set({ scope: { jobAccess: "all", departments: [], regions: [] } })
        .where(eq(t.customRoles.key, scopedKey));
      await db.insert(t.documentAccessRoles).values([
        { workspaceId: fx.workspaceId, documentId: resume, roleKey: scopedKey, accessLevel: "manage" },
        // An explicit rule that leaves this role out: only others may open it.
        { workspaceId: fx.workspaceId, documentId: second, roleKey: viewerKey, accessLevel: "read" },
      ]);
      actAs(manager, scopedKey);
      const shown = await preview(holdId);
      expect(shown.people[0]).toMatchObject({ otherHoldDocuments: [], otherHoldHidden: true });
      expect(JSON.stringify(shown)).not.toContain("Board minutes");
      await db.update(t.customRoles).set({ scope: { jobAccess: "assigned", departments: [], regions: [] } })
        .where(eq(t.customRoles.key, scopedKey));
      await removeUsers([manager]);
    });
  });

  it("says whether a waiting deletion retries by itself", async () => {
    const person = await addCandidate();
    const holdId = await place(await addDocument([person]));
    const [job] = await db
      .insert(t.candidateDeletionJobs)
      .values({ workspaceId: fx.workspaceId, candidateId: person, dedupeKey: `candidate:${person}`, requestType: "candidate_delete", status: "failed" })
      .returning();
    expect((await preview(holdId)).people[0]!.deletionRequested).toBe("automatic");
    await db.update(t.candidateDeletionJobs).set({ status: "blocked" }).where(eq(t.candidateDeletionJobs.id, job!.id));
    expect((await preview(holdId)).people[0]!.deletionRequested).toBe("manual");
  });

  it("still shows who lifted a hold, and why, after its document is erased", async () => {
    const person = await addCandidate();
    const resume = await addDocument([person]);
    const holdId = await place(resume, "Audit 12");
    await release(holdId, "Audit 12 closed");
    await graceOver(holdId);
    expect(await anonymize(person)).toBe("anonymized");

    expect(await listHoldsOfRemovedDocuments()).toContainEqual(
      expect.objectContaining({ holdId, reason: "Audit 12", releaseReason: "Audit 12 closed", releasedByName: "Test admin" }),
    );
    actAs(admin, viewerKey);
    expect(await listHoldsOfRemovedDocuments()).toEqual([]);
    actAs(other.userId, "owner", other.workspaceId);
    expect(await listHoldsOfRemovedDocuments()).toEqual([]);
  });

  describe("deletion by a person", () => {
    const trash = (id: string) =>
      db.update(t.candidates).set({ deletedAt: new Date() }).where(eq(t.candidates.id, id));
    const remove = (id: string) => permanentlyDeleteCandidate(id, "integration", fx.workspaceId);

    it("waits for a release made before the upgrade to be confirmed, and for the delay", async () => {
      const person = await addCandidate();
      const resume = await addDocument([person]);
      const holdId = await releasedBeforeUpgrade(resume);
      await trash(person);

      expect(await remove(person)).toMatchObject({ ok: false, legalHold: true });
      expect(await deleteDocument({ documentId: resume })).toMatchObject({ ok: false });
      const { token } = await preview(holdId);
      await resumeLegalHoldRetention({ holdId, token });
      expect(await remove(person)).toMatchObject({ ok: false, legalHold: true });
      expect(storageDelete).not.toHaveBeenCalled();

      await graceOver(holdId);
      expect(await remove(person)).toMatchObject({ ok: true });
      expect(await documentExists(resume)).toBe(false);
      expect(await holdRow(holdId)).toMatchObject({ documentId: null, releasedById: admin });
    });

    it("lets an owner delete the document once the delay is over, keeping the record", async () => {
      const resume = await addDocument([await addCandidate()]);
      const holdId = await place(resume);
      await release(holdId);
      expect(await deleteDocument({ documentId: resume })).toMatchObject({ ok: false });
      await graceOver(holdId);
      expect(await deleteDocument({ documentId: resume })).toMatchObject({ ok: true });
      expect(await holdRow(holdId)).toMatchObject({ documentId: null });
    });

    it("never lets an active hold lose its document", async () => {
      const resume = await addDocument([await addCandidate()]);
      const holdId = await place(resume);
      await db.transaction((tx) => detachLiftedHolds(tx, fx.workspaceId, [resume]));
      expect((await holdRow(holdId)).documentId).toBe(resume);
      await expect(db.delete(t.documents).where(eq(t.documents.id, resume))).rejects.toThrow();
      expect(await deleteDocument({ documentId: resume })).toMatchObject({ ok: false });
    });
  });

  it("a slow storage does not let the deletion run outlast its lease", async () => {
    const people = [];
    for (let i = 0; i < 3; i += 1) {
      const person = await addCandidate({ deletedAt: new Date() });
      await addDocument([person]);
      await db.insert(t.candidateDeletionJobs).values({
        workspaceId: fx.workspaceId,
        candidateId: person,
        dedupeKey: `candidate:${person}`,
        requestType: "candidate_delete",
        status: "pending",
      });
      people.push(person);
    }
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      storageDelete.mockImplementation(async () => {
        vi.setSystemTime(Date.now() + 61_000);
      });
      const response = await runDeletions({} as never);
      expect(await response.json()).toMatchObject({ claimed: 3, deferred: 2 });
    } finally {
      vi.useRealTimers();
    }
    const jobs = await db
      .select({ status: t.candidateDeletionJobs.status, attempts: t.candidateDeletionJobs.attempts, lockedBy: t.candidateDeletionJobs.lockedBy })
      .from(t.candidateDeletionJobs)
      .where(inArray(t.candidateDeletionJobs.candidateId, people));
    // The two left over wait, untried, for the next run.
    expect(jobs.filter((job) => job.status === "pending")).toEqual(
      [0, 1].map(() => ({ status: "pending", attempts: 0, lockedBy: null })),
    );
  });

  describe("at the same time", () => {
    /** A transaction holding the candidate's lock, like retention or a placement under way. */
    async function holdingLock(candidateId: string, work: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<unknown>) {
      let finish!: () => void;
      const gate = new Promise<void>((resolve) => (finish = resolve));
      let ready!: () => void;
      const locked = new Promise<void>((resolve) => (ready = resolve));
      const done = db.transaction(async (tx) => {
        await tx.select({ id: t.candidates.id }).from(t.candidates).where(eq(t.candidates.id, candidateId)).for("update");
        await work(tx);
        ready();
        await gate;
      });
      await locked;
      return { finish: async () => (finish(), await done) };
    }
    const settledWithin = async (promise: Promise<unknown>, ms = 500) =>
      Promise.race([
        promise.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms)),
      ]);

    it("retention sees a hold being placed while it waits for the person", async () => {
      const person = await addCandidate();
      const resume = await addDocument([person]);
      const placing = await holdingLock(person, (tx) =>
        tx.insert(t.documentLegalHolds).values({ workspaceId: fx.workspaceId, documentId: resume, reason: "Now" }),
      );
      const run = anonymize(person);
      expect(await settledWithin(run)).toBe(false);
      await placing.finish();
      expect(await run).toBe("skipped_legal_hold");
      expect(await documentExists(resume)).toBe(true);
    });

    /** Run retention and stop it at its last step, erasing the files, before it commits. */
    async function erasing(person: string) {
      const pending: Array<() => void> = [];
      let reached!: () => void;
      const started = new Promise<void>((resolve) => (reached = resolve));
      // One call for each file of theirs.
      storageDelete.mockImplementation(() => new Promise<void>((resolve) => (pending.push(resolve), reached())));
      const run = anonymize(person);
      await started;
      return { run, finish: () => pending.forEach((resolve) => resolve()) };
    }

    it.each(["erased", "kept"] as const)(
      "placing a hold on a document to be %s waits while retention is erasing that person",
      async (fate) => {
        const person = await addCandidate();
        await addDocument([person]);
        // A kept document stays where it is, so only the person's lock makes the hold wait.
        const target = await addDocument([person], { signatureStatus: fate === "kept" ? "signed" : "unsigned" });
        const retention = await erasing(person);
        const placing = placeDocumentLegalHold({ documentId: target, reason: "Too late" });
        expect(await settledWithin(placing)).toBe(false);
        retention.finish();
        expect(await retention.run).toBe("anonymized");
        // Refused when the document is gone, rather than reported as protecting it.
        expect((await placing).ok).toBe(fate === "kept");
      },
    );

    it("permanent deletion keeps the files of a hold placed after it started", async () => {
      const person = await addCandidate({ deletedAt: new Date() });
      const resume = await addDocument([person]);
      const placing = await holdingLock(person, (tx) =>
        tx.insert(t.documentLegalHolds).values({ workspaceId: fx.workspaceId, documentId: resume, reason: "Now" }),
      );
      const deletion = permanentlyDeleteCandidate(person, "integration", fx.workspaceId);
      expect(await settledWithin(deletion, 1500)).toBe(false);
      await placing.finish();
      expect(await deletion).toMatchObject({ ok: false, legalHold: true });
      expect(storageDelete).not.toHaveBeenCalled();
    });

    it("releases once when two people confirm together", async () => {
      const resume = await addDocument([await addCandidate()]);
      const holdId = await place(resume);
      const { token } = await preview(holdId);
      const results = await Promise.all(
        ["First", "Second"].map((releaseReason) => releaseDocumentLegalHold({ holdId, releaseReason, token })),
      );
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      const logs = await db.select().from(t.auditLogs).where(eq(t.auditLogs.resourceId, resume));
      expect(logs.filter((row) => row.action === "document.legal_hold_released")).toHaveLength(1);
    });

    it("a hold placed while another is being lifted always wins", async () => {
      for (let round = 0; round < 8; round += 1) {
        const person = await addCandidate();
        const resume = await addDocument([person]);
        const second = await addDocument([person]);
        const holdId = await place(resume);
        const { token } = await preview(holdId);
        const [lifted, placed] = await Promise.all([
          releaseDocumentLegalHold({ holdId, releaseReason: "Closed", token }),
          placeDocumentLegalHold({ documentId: second, reason: "New matter" }),
          anonymize(person),
        ]);
        expect(placed).toEqual({ ok: true });
        // Either the lift came first, or it was refused for showing stale facts.
        if (!lifted.ok) expect((await holdRow(holdId)).releasedAt).toBeNull();
        await graceOver(holdId);
        expect(await anonymize(person)).toBe("skipped_legal_hold");
        expect(await documentExists(second)).toBe(true);
      }
    });
  });

  it("leaves 0.6 able to run its own queries after a rollback", async () => {
    const person = await addCandidate();
    const resume = await addDocument([person]);
    const attached = await addDocument([person]);
    await releasedBeforeUpgrade(attached);
    const holdId = await place(resume);
    await release(holdId);
    await graceOver(holdId);
    await db.transaction((tx) => detachLiftedHolds(tx, fx.workspaceId, [resume]));
    // 0.6.x `heldCandidateIds`: any hold joined to an association, released or not.
    const rows = (await db.execute(sql`
      select da."target_id" as id from "document_legal_holds" h
      inner join "document_associations" da
        on da."document_id" = h."document_id" and da."workspace_id" = h."workspace_id"
      where da."target_id" = ${person}::uuid
    `)) as unknown as Array<{ id: string }>;
    // The one still attached keeps blocking there; the detached one matches nothing.
    expect(rows).toHaveLength(1);
  });
});
