import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  activityEvents,
  applications,
  bulkOperationItems,
  bulkOperations,
  candidatePortalCredentials,
  candidatePortalSessions,
  candidateTags,
  candidates,
  db,
  documentAssociations,
  documentLegalHolds,
  documents,
  emailOutbox,
  poolEntries,
} from "@harly/db";

import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

vi.mock("server-only", () => ({}));
vi.mock("@/i18n/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));

import { transitionApplications } from "@/features/applications/transitions";
import { asCandidateSees } from "@/features/portal/rejection-visibility";

import { mergeCandidates, previewCandidateMerge } from "./merge";

describe.skipIf(!runPipelineIntegration)("what a merge refuses (database)", () => {
  let fx: PipelineFixture;
  let admin: string;
  let second: string;

  async function person(extra: Partial<typeof candidates.$inferInsert> = {}) {
    const [row] = await db
      .insert(candidates)
      .values({
        workspaceId: fx.workspaceId,
        firstName: "Sam",
        lastName: "Twin",
        email: `${randomUUID()}@example.test`,
        ...extra,
      })
      .returning({ id: candidates.id });
    return row!.id;
  }
  const pair = async () => [await person(), await person()] as const;
  async function apply(candidateId: string, stage = fx.stages.screening!.id, jobId = fx.jobId) {
    const [row] = await db
      .insert(applications)
      .values({ workspaceId: fx.workspaceId, candidateId, jobId, currentStageId: stage })
      .returning({ id: applications.id });
    return row!.id;
  }
  const input = (survivorId: string, duplicateId: string, actorUserId = admin) => ({
    workspaceId: fx.workspaceId,
    actorUserId,
    survivorId,
    duplicateId,
  });
  const codes = async (survivorId: string, duplicateId: string) =>
    (await previewCandidateMerge(input(survivorId, duplicateId))).blockers.map((blocker) => blocker.code);
  const live = async (id: string) =>
    (await db.select({ deletedAt: candidates.deletedAt }).from(candidates).where(eq(candidates.id, id)))[0]!
      .deletedAt === null;

  async function refused(survivorId: string, duplicateId: string, code: string) {
    expect(await codes(survivorId, duplicateId)).toEqual([code]);
    await expect(mergeCandidates(input(survivorId, duplicateId))).rejects.toMatchObject({ blocker: { code } });
    expect(await live(duplicateId)).toBe(true);
  }

  beforeAll(async () => {
    fx = await createPipelineFixture();
    admin = await addMember(fx.workspaceId, "admin", "admin");
    second = await addMember(fx.workspaceId, "admin", "second");
  });

  afterAll(async () => {
    await fx?.cleanup();
    await removeUsers([admin, second]);
  });

  it("refuses while a legal hold covers a document of either, and merges once released", async () => {
    const [survivor, duplicate] = await pair();
    const applicationId = await apply(survivor);
    const [document] = await db
      .insert(documents)
      .values({
        workspaceId: fx.workspaceId,
        name: "Contract",
        originalName: "contract.pdf",
        storageKey: `workspaces/${fx.workspaceId}/${randomUUID()}.pdf`,
        mimeType: "application/pdf",
        sizeBytes: 1,
        checksum: "synthetic",
      } as typeof documents.$inferInsert)
      .returning({ id: documents.id });
    await db.insert(documentAssociations).values({
      workspaceId: fx.workspaceId,
      documentId: document!.id,
      targetType: "application",
      targetId: applicationId,
    } as typeof documentAssociations.$inferInsert);
    const [hold] = await db
      .insert(documentLegalHolds)
      .values({ workspaceId: fx.workspaceId, documentId: document!.id, reason: "Dispute" })
      .returning({ id: documentLegalHolds.id });
    await refused(survivor, duplicate, "legalHold");
    await db.update(documentLegalHolds).set({ releasedAt: new Date() }).where(eq(documentLegalHolds.id, hold!.id));
    expect(await codes(survivor, duplicate)).toEqual([]);
  });

  it("refuses while a background action has someone left to do", async () => {
    const [survivor, duplicate] = await pair();
    const [operation] = await db
      .insert(bulkOperations)
      .values({
        workspaceId: fx.workspaceId,
        createdById: admin,
        action: "tag",
        params: { action: "tag", label: "x" },
        total: 1,
        status: "running",
        idempotencyKey: randomUUID(),
      })
      .returning({ id: bulkOperations.id });
    await db.insert(bulkOperationItems).values({
      workspaceId: fx.workspaceId,
      operationId: operation!.id,
      candidateId: duplicate,
    });
    await refused(survivor, duplicate, "bulkRunning");
    await db.update(bulkOperations).set({ status: "done" }).where(eq(bulkOperations.id, operation!.id));
    expect(await codes(survivor, duplicate)).toEqual([]);
  });

  const reject = (applicationId: string) =>
    transitionApplications({
      workspaceId: fx.workspaceId,
      actor: allowAllActor(admin),
      applicationIds: [applicationId],
      transition: {
        kind: "reject",
        rejection: { reasonCode: "other", sendEmail: true, emailDelayHours: 24 },
      },
    });

  const seen = async (applicationId: string) => {
    const [row] = await db.select().from(applications).where(eq(applications.id, applicationId));
    const [visible] = await asCandidateSees(fx.workspaceId, [row!]);
    return { status: visible!.status, stage: visible!.currentStageId, updatedAt: visible!.updatedAt };
  };

  it("refuses while a rejection email is still to be sent, telling the candidate nothing", async () => {
    const [survivor, duplicate] = await pair();
    const applicationId = await apply(duplicate);
    await reject(applicationId);
    const before = await seen(applicationId);
    expect(before.status).toBe("active");
    await refused(survivor, duplicate, "rejectionPending");
    expect(await seen(applicationId)).toEqual(before);
  });

  it("keeps a rejection whose email was cancelled invisible after the merge", async () => {
    const [survivor, duplicate] = await pair();
    const applicationId = await apply(duplicate);
    await reject(applicationId);
    // Cancelled before it was due, and the due time has passed.
    const due = new Date(Date.now() - 60_000);
    await db.execute(sql`
      update activity_events set metadata = metadata || jsonb_build_object('candidateNoticeAt', ${due.toISOString()}::text)
      where entity_id = ${applicationId} and type = 'application.rejected'
    `);
    await db
      .update(emailOutbox)
      .set({ status: "cancelled", updatedAt: new Date(due.getTime() - 60_000) })
      .where(and(eq(emailOutbox.workspaceId, fx.workspaceId), eq(emailOutbox.kind, "pipeline.rejected")));
    const before = await seen(applicationId);
    expect(before.status).toBe("active");
    await mergeCandidates(input(survivor, duplicate));
    expect(await seen(applicationId)).toEqual(before);
    const events = await db
      .select({ type: activityEvents.type })
      .from(activityEvents)
      .where(eq(activityEvents.entityId, applicationId));
    expect(events.map((event) => event.type)).toContain("application.rejected");
  });

  it("lets one of two people merging the same pair win", async () => {
    for (const reversed of [false, true]) {
      const [a, b] = await pair();
      const results = await Promise.allSettled([
        mergeCandidates(input(a, b)),
        mergeCandidates(reversed ? input(b, a, second) : input(a, b, second)),
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.find((result) => result.status === "rejected")).toMatchObject({
        reason: { blocker: { code: "alreadyMerged" } },
      });
      expect([await live(a), await live(b)].filter(Boolean)).toHaveLength(1);
      const merged = await db
        .select({ id: activityEvents.id })
        .from(activityEvents)
        .where(and(eq(activityEvents.type, "candidate.merged"), sql`${activityEvents.entityId} in (${a}, ${b})`));
      expect(merged).toHaveLength(1);
    }
  });

  it("says what will be lost", async () => {
    const [survivor, duplicate] = await pair();
    for (const candidateId of [survivor, duplicate]) {
      await db.insert(candidateTags).values({ workspaceId: fx.workspaceId, candidateId, label: "Senior" });
      await db.insert(poolEntries).values({ workspaceId: fx.workspaceId, candidateId, addedById: admin });
      await db.insert(candidatePortalCredentials).values({
        workspaceId: fx.workspaceId,
        candidateId,
        passwordHash: "synthetic",
      } as typeof candidatePortalCredentials.$inferInsert);
    }
    await db.insert(candidatePortalSessions).values({
      workspaceId: fx.workspaceId,
      candidateId: duplicate,
      tokenHash: randomUUID(),
      expiresAt: new Date(Date.now() + 86_400_000),
    } as typeof candidatePortalSessions.$inferInsert);
    const { losses } = await previewCandidateMerge(input(survivor, duplicate));
    expect(losses).toEqual({ sessions: 1, password: 1, links: 0, invitations: 0, tags: 1, poolEntry: 1 });
  });
});
