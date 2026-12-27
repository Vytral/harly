import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  activityEvents,
  applications,
  db,
  documentRequests,
  mailMessages,
  mailThreads,
  member,
  offers,
  workspaceSettings,
} from "@harly/db";

import type { ApplicationTransition } from "@/features/applications/transitions";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

import { listPortalApplications } from "./applications-data";
import { statusChangedAtTheCandidateSees } from "./rejection-visibility";

vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => undefined,
}));

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

describe.skipIf(!runPipelineIntegration)("the last update a candidate is shown (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    await db
      .insert(member)
      .values({ id: randomUUID(), organizationId: fx.workspaceId, userId: fx.userId, role: "owner", createdAt: new Date() });
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, candidatePortalEnabled: true, candidateMessagesEnabled: true })
      .onConflictDoUpdate({
        target: workspaceSettings.organizationId,
        set: { candidatePortalEnabled: true, candidateMessagesEnabled: true },
      });
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  /** An application sent ten days ago that nothing has happened to since. */
  async function applied() {
    const target = await fx.addApplication({ stageId: fx.stages.screening!.id });
    await db
      .update(applications)
      .set({ appliedAt: ago(10), updatedAt: ago(10) })
      .where(eq(applications.id, target.applicationId));
    return target;
  }
  type Target = Awaited<ReturnType<typeof applied>>;

  const scope = (target: Target) => ({ workspaceId: fx.workspaceId, candidateId: target.candidateId });
  async function shown(target: Target) {
    const [row] = await listPortalApplications({ ...scope(target), withStages: true });
    return row!.updatedAt.getTime();
  }
  const changedAt = async (target: Target) => {
    const rows = await listPortalApplications({ ...scope(target), withStages: true });
    return (await statusChangedAtTheCandidateSees(fx.workspaceId, rows)).get(target.applicationId)!.getTime();
  };
  const transition = async (target: Target, change: ApplicationTransition) => {
    const { transitionApplications } = await import("@/features/applications/transitions");
    await transitionApplications({
      workspaceId: fx.workspaceId,
      actor: allowAllActor(fx.userId),
      applicationIds: [target.applicationId],
      transition: change,
    });
  };

  it("does not move when an owner is assigned or the row changes for the team", async () => {
    const target = await applied();
    const before = await shown(target);
    const { assignApplicationOwners } = await import("@/features/applications/ownership");
    await assignApplicationOwners({
      workspaceId: fx.workspaceId,
      actorUserId: fx.userId,
      applicationIds: [target.applicationId],
      ownerId: fx.userId,
    });
    const [stored] = await db.select().from(applications).where(eq(applications.id, target.applicationId));
    // API clients still see the change.
    expect(stored!.updatedAt.getTime()).toBeGreaterThan(before + 9 * DAY);
    expect(await shown(target)).toBe(before);
  });

  it("moves for a step they can see", async () => {
    const target = await applied();
    const before = await shown(target);
    await transition(target, { kind: "move", toStageId: fx.stages.interview!.id });
    expect(await shown(target)).toBeGreaterThan(before + 9 * DAY);
  });

  it("moves for a document request, an offer and a message, not for what they cannot see", async () => {
    const target = await applied();
    const applicationId = target.applicationId;
    await db.insert(offers).values({
      workspaceId: fx.workspaceId,
      applicationId,
      candidateId: target.candidateId,
      jobId: fx.jobId,
      title: "Draft",
      status: "draft",
      createdById: fx.userId,
    });
    const [thread] = await db
      .insert(mailThreads)
      .values({
        workspaceId: fx.workspaceId,
        candidateId: target.candidateId,
        applicationId,
        source: "provider",
        subject: "Question",
        normalizedSubject: "question",
        participantEmail: "someone@example.test",
        portalAt: ago(9),
        lastMessageAt: new Date(),
      })
      .returning({ id: mailThreads.id });
    const message = (textBody: string, fromEmail: string, receivedAt: Date, messageId: string) => ({
      workspaceId: fx.workspaceId,
      threadId: thread!.id,
      candidateId: target.candidateId,
      applicationId,
      direction: "inbound" as const,
      fromEmail,
      toEmails: [],
      subject: "Question",
      textBody,
      messageId,
      receivedAt,
    });
    // A colleague's remark in the same thread.
    await db.insert(mailMessages).values(message("Internal", "colleague@example.test", new Date(), "<a@example.test>"));
    expect(await shown(target)).toBe((await changedAt(target)));

    const requested = ago(8);
    await db.insert(documentRequests).values({
      workspaceId: fx.workspaceId,
      applicationId,
      candidateId: target.candidateId,
      title: "Proof",
      status: "pending",
      createdAt: requested,
    });
    expect(await shown(target)).toBe(requested.getTime());

    const written = ago(7);
    await db.insert(mailMessages).values(message("Hello", "x@example.test", written, `<portal.${applicationId}.1@example.test>`));
    expect(await shown(target)).toBe(written.getTime());

    const sent = ago(6);
    await db.update(offers).set({ status: "sent", sentAt: sent }).where(eq(offers.applicationId, applicationId));
    expect(await shown(target)).toBe(sent.getTime());
  });

  it("dates an ending by when it happened, whatever is written on the row later", async () => {
    const target = await applied();
    await transition(target, { kind: "withdraw" });
    const ended = ago(40);
    await db
      .update(activityEvents)
      .set({ createdAt: ended })
      .where(and(eq(activityEvents.entityId, target.applicationId), eq(activityEvents.type, "application.withdrawn")));
    await db.update(applications).set({ updatedAt: new Date() }).where(eq(applications.id, target.applicationId));
    expect(await changedAt(target)).toBe(ended.getTime());

    const { sendPortalMessage } = await import("./messages");
    expect(
      await sendPortalMessage(scope(target), {
        applicationId: target.applicationId,
        body: "Still there?",
        clientId: "c1",
        subject: "Question",
      }),
    ).toEqual({ ok: false, reason: "closed" });
  });
});
