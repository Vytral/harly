import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import {
  activityEvents,
  candidatePortalNotifications,
  db,
  documentRequestPackages,
  documentRequests,
  documents,
  jobHiringTeam,
  member,
  notifications,
  user,
} from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));

import { expireOverdueDocuments } from "./expiry";
import {
  reconcileDocumentRequestPackage,
  resolveDocumentRequestStaff,
  sendDocumentRequestReminders,
} from "./requests-service";

describe.skipIf(!runPipelineIntegration)("document request lifecycle (integration)", () => {
  let fixture: PipelineFixture;
  let applicationId: string;
  let candidateId: string;
  let otherUserId: string;
  const now = new Date();
  const inHours = (hours: number) => new Date(now.getTime() + hours * 3_600_000);

  async function addRequest(values: Partial<typeof documentRequests.$inferInsert> = {}) {
    const [row] = await db
      .insert(documentRequests)
      .values({
        workspaceId: fixture.workspaceId,
        applicationId,
        candidateId,
        title: `Passport copy ${randomUUID().slice(0, 4)}`,
        requestedById: fixture.userId,
        ...values,
      })
      .returning();
    return row!;
  }

  beforeAll(async () => {
    fixture = await createPipelineFixture();
    const applied = fixture.stages.applied;
    if (!applied) throw new Error("fixture has no applied stage");
    ({ applicationId, candidateId } = await fixture.addApplication({ stageId: applied.id }));
    otherUserId = `fixture-other-${randomUUID().slice(0, 8)}`;
    await db.insert(user).values({
      id: otherUserId,
      name: "Hiring Manager",
      email: `${otherUserId}@example.test`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.insert(member).values({
      id: randomUUID(),
      organizationId: fixture.workspaceId,
      userId: otherUserId,
      role: "member",
      createdAt: new Date(),
    });
    await db.insert(jobHiringTeam).values({
      workspaceId: fixture.workspaceId,
      jobId: fixture.jobId,
      userId: otherUserId,
    });
  });

  afterAll(async () => {
    if (!fixture) return;
    await fixture.cleanup();
    await db.delete(user).where(eq(user.id, otherUserId));
  });

  it("falls back to the hiring team when the requester is no longer a member", async () => {
    // The fixture owner has no membership row, so the requester counts as gone.
    const staff = await resolveDocumentRequestStaff(db, {
      workspaceId: fixture.workspaceId,
      applicationId,
      requestedById: fixture.userId,
    });
    expect(staff).toEqual([otherUserId]);
    expect(
      await resolveDocumentRequestStaff(db, { workspaceId: fixture.workspaceId, applicationId, requestedById: null }),
    ).toEqual([otherUserId]);
    expect(
      await resolveDocumentRequestStaff(db, { workspaceId: fixture.workspaceId, applicationId, requestedById: otherUserId }),
    ).toEqual([otherUserId]);
  });

  it("reminds a pending request once a day, notifies the requester once, and skips resolved ones", async () => {
    const soon = await addRequest({ dueAt: inHours(24) });
    const farOff = await addRequest({ dueAt: inHours(24 * 10) });
    const submitted = await addRequest({ dueAt: inHours(-5), status: "submitted" });
    const overdue = await addRequest({ dueAt: inHours(-5) });

    const first = await sendDocumentRequestReminders(db, now);
    expect(first.reminded).toBe(2);
    expect(first.overdue).toBe(1);

    const reminders = await db
      .select()
      .from(candidatePortalNotifications)
      .where(and(
        eq(candidatePortalNotifications.workspaceId, fixture.workspaceId),
        eq(candidatePortalNotifications.type, "document_reminder"),
      ));
    expect(reminders).toHaveLength(2);

    const [reloaded] = await db.select().from(documentRequests).where(eq(documentRequests.id, soon.id));
    expect(reloaded?.lastReminderAt).not.toBeNull();
    for (const untouched of [farOff, submitted]) {
      const [row] = await db.select().from(documentRequests).where(eq(documentRequests.id, untouched.id));
      expect(row?.lastReminderAt).toBeNull();
    }

    const staff = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.workspaceId, fixture.workspaceId), eq(notifications.type, "document.request_overdue")));
    expect(staff.map((row) => row.userId)).toEqual([otherUserId]);
    expect(staff[0]?.dedupeKey).toBe(`doc-request-overdue-${overdue.id}`);

    // Same day: nothing more. A day later: the candidate hears again.
    expect((await sendDocumentRequestReminders(db, inHours(1))).reminded).toBe(0);
    const nextDay = await sendDocumentRequestReminders(db, inHours(25));
    expect(nextDay.reminded).toBe(2);
    const staffAfter = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.workspaceId, fixture.workspaceId), eq(notifications.type, "document.request_overdue")));
    // The first request does not notify twice; the one that has just turned overdue does.
    expect(staffAfter.map((row) => row.dedupeKey).sort()).toEqual(
      [`doc-request-overdue-${overdue.id}`, `doc-request-overdue-${soon.id}`].sort(),
    );
  });

  it("keeps cancelled requests as history without blocking the package", async () => {
    const [pkg] = await db
      .insert(documentRequestPackages)
      .values({ workspaceId: fixture.workspaceId, applicationId, candidateId, status: "pending" })
      .returning({ id: documentRequestPackages.id });
    const accepted = await addRequest({ packageId: pkg!.id, status: "accepted" });
    const cancelled = await addRequest({ packageId: pkg!.id, status: "cancelled" });

    const state = await db.transaction((tx) =>
      reconcileDocumentRequestPackage(tx, { workspaceId: fixture.workspaceId, packageId: pkg!.id }),
    );
    expect(state).toBe("completed");

    await db.update(documentRequests).set({ status: "cancelled" }).where(eq(documentRequests.id, accepted.id));
    const allCancelled = await db.transaction((tx) =>
      reconcileDocumentRequestPackage(tx, { workspaceId: fixture.workspaceId, packageId: pkg!.id }),
    );
    expect(allCancelled).toBe("cancelled");
    expect(cancelled.id).toBeDefined();
  });

  it("keeps the signature status of a document that outlived its validity date", async () => {
    const insertDocument = async (signatureStatus: string, expiresAt: Date) => {
      const [row] = await db
        .insert(documents)
        .values({
          workspaceId: fixture.workspaceId,
          name: `Contract ${randomUUID().slice(0, 4)}`,
          originalName: "contract.pdf",
          mimeType: "application/pdf",
          sizeBytes: 10,
          checksum: "a".repeat(64),
          storageKey: `fixtures/${randomUUID()}.pdf`,
          ownerId: fixture.userId,
          signatureStatus,
          expiresAt,
        })
        .returning({ id: documents.id });
      return row!.id;
    };
    const signed = await insertDocument("signed", inHours(-48));
    const unsigned = await insertDocument("unsigned", inHours(-48));
    const future = await insertDocument("signed", inHours(48));

    const first = await expireOverdueDocuments(db);
    expect(first.lapsed).toBeGreaterThanOrEqual(2);
    for (const [id, status] of [[signed, "signed"], [unsigned, "unsigned"], [future, "signed"]] as const) {
      const [row] = await db.select({ signatureStatus: documents.signatureStatus }).from(documents).where(eq(documents.id, id));
      expect(row?.signatureStatus).toBe(status);
    }
    const events = (id: string) =>
      db
        .select()
        .from(activityEvents)
        .where(and(eq(activityEvents.entityId, id), eq(activityEvents.type, "document.expired")));
    expect(await events(signed)).toHaveLength(1);
    expect(await events(unsigned)).toHaveLength(1);
    expect(await events(future)).toHaveLength(0);

    // A second run records nothing new for the same expiry date.
    await expireOverdueDocuments(db);
    expect(await events(signed)).toHaveLength(1);
  });
});
