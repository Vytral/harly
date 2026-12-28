/**
 * The communications log: what it lists, who may read it, what it never says,
 * and linking email queued before rows carried their candidate.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, like, sql } from "drizzle-orm";

import { encodeCursor, generateApiKey } from "@harly/api";
import {
  apiKeys,
  applications,
  bulkOperationItems,
  bulkOperations,
  candidates,
  db,
  dsarRequests,
  emailOutbox,
  mailMessages,
  mailThreads,
  member,
  offers,
  rateLimitBuckets,
  signatureEnvelopes,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "" }));
vi.mock("server-only", () => ({}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: async () => ({
    organization: { id: ctx.workspaceId, name: "Fixture", slug: "fixture" },
    user: { id: ctx.userId, email: "fixture@example.test", name: "Fixture" },
    role: "owner",
    roleKey: "owner",
  }),
  getWorkspaceContextOrNull: async () => null,
}));

import * as route from "@/app/api/v1/candidates/[id]/communications/route";
import { transitionApplications } from "@/features/applications/transitions";
import { PERMISSIONS, unrestrictedRoleScope } from "@/features/workspaces/permissions";
import { enqueueEmailOutbox } from "@/lib/email/outbox-processor";
import { outboxMessageId } from "@/lib/email/message-id";
import { candidatesTools } from "@/lib/mcp/tools/candidates";

import { listCandidateCommunications } from "./log";
import { communicationLogCoverage, linkOutboxBacklog } from "./log-backfill";
import { recordSkippedBulkEmail } from "./log-skipped";

describe.skipIf(!runPipelineIntegration)("communications log", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  let key = "";

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.userId;
    await db.insert(member).values({
      id: `m-${randomUUID()}`,
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "owner",
      createdAt: new Date(),
    });
    const generated = generateApiKey({ type: "secret", environment: "test" });
    await db.insert(apiKeys).values({
      workspaceId: fx.workspaceId,
      name: "log",
      type: "secret",
      environment: "test",
      prefix: generated.prefix,
      last4: generated.last4,
      hashedKey: generated.hashedKey,
      scopes: ["candidates:read"],
      createdById: fx.userId,
    });
    key = generated.raw;
  });

  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
  });

  const owner = () => ({
    workspaceId: fx.workspaceId,
    userId: fx.userId,
    permissions: [...PERMISSIONS],
    scope: unrestrictedRoleScope(),
  });
  const assignedOnly = (userId = `nobody-${randomUUID()}`) => ({
    ...owner(),
    userId,
    permissions: ["candidates:view" as const],
    scope: { ...unrestrictedRoleScope(), jobAccess: "assigned" as const },
  });
  const log = async (candidateId: string, actor = owner(), limit = 50) =>
    (await listCandidateCommunications(actor, candidateId, { limit }))!;

  const person = () => fx.addApplication({ stageId: fx.stages.applied!.id });
  const emailOf = async (candidateId: string) =>
    (await db.select({ email: candidates.email }).from(candidates).where(eq(candidates.id, candidateId)))[0]!.email;
  const rowOf = async (id: string) => (await db.select().from(emailOutbox).where(eq(emailOutbox.id, id)))[0]!;

  const bulk = (candidateId: string, applicationId: string | null, subject = "Synthetic subject") =>
    enqueueEmailOutbox(
      fx.workspaceId,
      "candidate.bulk",
      { candidateId, applicationId, candidateEmail: "x@example.test", subject, bodyHtml: "<p>secret body</p>" },
      `t:${randomUUID()}`,
      fx.userId,
    );

  it("links an email at enqueue and says who moved, how it stands and what was not sent", async () => {
    const { candidateId, applicationId } = await person();
    const move = (toStageId: string, notifyCandidate: boolean) =>
      transitionApplications({
        workspaceId: fx.workspaceId,
        actor: allowAllActor(fx.userId),
        applicationIds: [applicationId],
        transition: { kind: "move", toStageId, notifyCandidate },
        source: { surface: "api" },
      });
    await move(fx.stages.screening!.id, true);
    await move(fx.stages.interview!.id, false);

    const items = await log(candidateId);
    expect(items.map((item) => [item.kind, item.state, item.reason])).toEqual([
      ["stage.email", "not_sent", "caller_skipped"],
      // The first move's email was waiting, so the second one did not replace it.
      ["pipeline.stage", "queued", null],
    ]);
    expect(items[1]).toMatchObject({ applicationId, sender: { type: "api" }, channel: "email" });
    expect(items[0]).toMatchObject({ applicationId, sender: { type: "api" } });
    expect(JSON.stringify(items)).not.toContain("@example.test");
  });

  it("shows a held rejection to the team as held back", async () => {
    const { candidateId, applicationId } = await person();
    await transitionApplications({
      workspaceId: fx.workspaceId,
      actor: allowAllActor(fx.userId),
      applicationIds: [applicationId],
      transition: {
        kind: "reject",
        rejection: { reasonCode: "other", note: "zebra private note", sendEmail: true, emailDelayHours: 24 },
      },
      source: { surface: "dashboard" },
    });

    const items = await log(candidateId);
    const email = items.find((item) => item.kind === "pipeline.rejected")!;
    expect(email.state).toBe("held");
    expect(new Date(email.scheduledFor!).getTime()).toBeGreaterThan(Date.now() + 23 * 3600_000);
    for (const notice of items.filter((item) => item.channel === "portal")) expect(notice.state).toBe("held");
    expect(JSON.stringify(items)).not.toContain("zebra");
  });

  it("lists a sent email once, with the subject of its conversation only for who may open it", async () => {
    const hidden = await fx.addJob();
    const { candidateId, applicationId } = await person();
    const [elsewhere] = await db
      .insert(applications)
      .values({ workspaceId: fx.workspaceId, candidateId, jobId: hidden.jobId, currentStageId: hidden.stages.applied!.id })
      .returning({ id: applications.id });
    const outboxId = await bulk(candidateId, null, "Queued subject");
    await db.update(emailOutbox).set({ status: "sent", sentAt: new Date() }).where(eq(emailOutbox.id, outboxId));
    // The thread is filed under an application the restricted person cannot see.
    const [thread] = await db
      .insert(mailThreads)
      .values({
        workspaceId: fx.workspaceId,
        source: "provider",
        subject: "Private thread subject",
        normalizedSubject: "private thread subject",
        candidateId,
        applicationId: elsewhere!.id,
      })
      .returning({ id: mailThreads.id });
    const message = (messageId: string, subject: string) =>
      db.insert(mailMessages).values({
        workspaceId: fx.workspaceId,
        threadId: thread!.id,
        candidateId,
        messageId,
        direction: "outbound",
        fromEmail: "team@company.test",
        subject,
        textBody: "body",
      });
    await message(outboxMessageId(outboxId), "Private copy subject");
    await message(`<${randomUUID()}@company.test>`, "Private manual subject");

    const all = await log(candidateId);
    expect(all.map((item) => item.kind).sort()).toEqual(["candidate.bulk", "message"]);
    expect(all.find((item) => item.id === outboxId)).toMatchObject({
      state: "sent",
      subject: "Private copy subject",
      link: { type: "thread", id: thread!.id },
    });

    const reader = assignedOnly();
    const { jobHiringTeam, user } = await import("@harly/db");
    await db.insert(user).values({ id: reader.userId, name: "R", email: `${reader.userId}@company.test`, createdAt: new Date(), updatedAt: new Date() });
    await db.insert(jobHiringTeam).values({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId: reader.userId });
    const seen = await log(candidateId, reader);
    expect(seen.map((item) => item.kind).sort()).toEqual(["candidate.bulk", "message"]);
    for (const item of seen) {
      expect(item.subject).toBeNull();
      expect(item.link?.type).not.toBe("thread");
    }
    expect(JSON.stringify(seen)).not.toContain("Private");
    expect(JSON.stringify(seen)).not.toContain("Queued subject");

    // What belongs to the job they cannot see is not there at all.
    await bulk(candidateId, elsewhere!.id);
    expect((await log(candidateId, reader)).length).toBe(2);
    expect((await log(candidateId)).length).toBe(3);
    const filtered = await listCandidateCommunications(owner(), candidateId, { limit: 10, applicationId });
    expect(filtered).toEqual([]);
    expect(await listCandidateCommunications(reader, candidateId, { limit: 10, applicationId: elsewhere!.id })).toEqual([]);
    await db.delete(user).where(eq(user.id, reader.userId));
  });

  it("refuses without permission, outside job scope, in another workspace and for a trashed candidate", async () => {
    const { candidateId } = await person();
    await bulk(candidateId, null);
    const read = (actor: Parameters<typeof listCandidateCommunications>[0]) =>
      listCandidateCommunications(actor, candidateId, { limit: 10 });
    expect(await read({ ...owner(), permissions: [] })).toBeNull();
    expect(await read(assignedOnly())).toBeNull();
    expect(await read({ ...owner(), workspaceId: other.workspaceId })).toBeNull();
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, candidateId));
    expect(await read(owner())).toBeNull();
  });

  it("keeps offer subjects and links from people without an offers permission", async () => {
    const { candidateId, applicationId } = await person();
    const { offerId } = await fx.addAcceptedOffer(applicationId);
    const id = await enqueueEmailOutbox(fx.workspaceId, "offer.extended", { offerId }, `t:${randomUUID()}`);
    await db.update(emailOutbox).set({ payload: { offerId, subject: "Salary 90000" } }).where(eq(emailOutbox.id, id));
    expect((await log(candidateId))[0]).toMatchObject({ subject: "Salary 90000", link: { type: "offer", id: applicationId } });
    const viewer = { ...owner(), permissions: ["candidates:view" as const] };
    expect((await log(candidateId, viewer))[0]).toMatchObject({ kind: "offer.extended", subject: null, link: null });
    await db.delete(offers).where(eq(offers.id, offerId));
  });

  it("pages by microsecond without repeating or skipping", async () => {
    const { candidateId } = await person();
    const ids = [];
    for (let i = 0; i < 4; i += 1) ids.push(await bulk(candidateId, null));
    // Three within one millisecond, two of them in the same microsecond.
    const stamps = ["000003", "000002", "000002", "000001"];
    for (const [index, id] of ids.entries()) {
      await db.execute(sql`update email_outbox set created_at = ${`2027-01-05T10:00:00.${stamps[index]}Z`}::timestamptz where id = ${id}`);
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const url = `https://example.test/api/v1/candidates/${candidateId}/communications?limit=1${cursor ? `&cursor=${cursor}` : ""}`;
      const response = await route.GET(new Request(url, { headers: { authorization: `Bearer ${key}` } }), {
        params: Promise.resolve({ id: candidateId }),
      });
      const body = await response.json();
      expect(response.status).toBe(200);
      seen.push(...body.data.map((item: { id: string }) => item.id));
      cursor = body.meta.pagination.nextCursor;
    } while (cursor);
    expect([...seen].sort()).toEqual([...ids].sort());
    expect(seen[0]).toBe(ids[0]);
    expect(seen.at(-1)).toBe(ids[3]);

    const bad = await route.GET(
      new Request(`https://example.test/x?cursor=${encodeCursor({ createdAt: "nope", id: "nope" })}`, {
        headers: { authorization: `Bearer ${key}` },
      }),
      { params: Promise.resolve({ id: candidateId }) },
    );
    expect(bad.status).toBe(400);

    const tool = candidatesTools.find((entry) => entry.name === "candidates_list_communications")!;
    const result = (await tool.run(tool.input.parse({ candidateId, limit: 3 }) as never, {
      workspaceId: fx.workspaceId,
      userId: fx.userId,
      clientName: "t",
      requestId: "t",
      appOrigin: "https://example.test",
    })) as { communications: { id: string }[]; nextCursor: string };
    expect(result.communications.map((item) => item.id)).toEqual(seen.slice(0, 3));
    expect(result.nextCursor).toBeTruthy();
  });

  it("answers why a bulk email left someone out, with a row nothing can send", async () => {
    const { candidateId } = await person();
    const input = {
      workspaceId: fx.workspaceId,
      actorId: fx.userId,
      batchId: randomUUID(),
      skipped: { suppressed: [], consentEnded: [candidateId], missingValue: [] },
    };
    await recordSkippedBulkEmail(input);
    await recordSkippedBulkEmail(input);
    const items = await log(candidateId);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ state: "not_sent", reason: "consent_ended" });
    expect((await rowOf(items[0]!.id)).status).toBe("cancelled");

    const [operation] = await db
      .insert(bulkOperations)
      .values({ workspaceId: fx.workspaceId, createdById: fx.userId, action: "email", total: 1, idempotencyKey: randomUUID() })
      .returning({ id: bulkOperations.id });
    await db.insert(bulkOperationItems).values({
      workspaceId: fx.workspaceId,
      operationId: operation!.id,
      candidateId,
      status: "skipped",
      reasonCode: "cannotEmail",
      processedAt: new Date(),
    });
    expect((await log(candidateId)).map((item) => item.reason).sort()).toEqual(["consent_ended", "unreachable"]);
  });

  it("links older email only where an id is certain, in resumable batches", async () => {
    const { candidateId, applicationId } = await person();
    const address = await emailOf(candidateId);
    const erased = await person();
    await db.update(candidates).set({ anonymizedAt: new Date() }).where(eq(candidates.id, erased.candidateId));
    const merged = await person();
    await db.update(candidates).set({ mergedIntoId: candidateId, deletedAt: new Date() }).where(eq(candidates.id, merged.candidateId));
    const stranger = await other.addApplication({ stageId: other.stages.applied!.id });
    const [dsar] = await db
      .insert(dsarRequests)
      .values({ workspaceId: fx.workspaceId, candidateId, type: "erasure", requestedBy: "candidate" })
      .returning({ id: dsarRequests.id });
    const { offerId } = await fx.addAcceptedOffer(applicationId);
    const [envelope] = await db
      .insert(signatureEnvelopes)
      .values({ workspaceId: fx.workspaceId, provider: "native", providerEnvelopeId: randomUUID(), kind: "offer", status: "sent", offerId })
      .returning({ id: signatureEnvelopes.id });
    const stamp = new Date("2020-01-01T00:00:00Z");
    const old = async (kind: string, payload: Record<string, unknown>, dedupeKey = `old:${randomUUID()}`) =>
      (
        await db
          .insert(emailOutbox)
          .values({ workspaceId: fx.workspaceId, kind, payload, dedupeKey, status: "cancelled", updatedAt: stamp })
          .returning({ id: emailOutbox.id })
      )[0]!.id;

    const linked = [
      await old("pipeline.stage", { applicationId }),
      await old("candidate.bulk", { candidateId }),
      await old("candidate.bulk", { candidateId: merged.candidateId }),
      await old("privacy.request.received", { candidateEmail: address }, `privacy-request:${dsar!.id}`),
      await old("automation.email", { candidateId, to: address.toUpperCase() }),
      await old("native.signature.invitation", { recipientEmail: address }, `native-signature:${envelope!.id}:${randomUUID()}`),
    ];
    const unlinked = [
      await old("automation.email", { candidateId, to: "boss@company.test" }),
      // Another signer of the same envelope.
      await old("native.signature.invitation", { recipientEmail: "witness@company.test" }, `native-signature:${envelope!.id}:${randomUUID()}`),
      await old("interview.scheduled", { candidateEmail: address }),
      await old("application.received.recruiter", { applicationId, candidateId }),
      await old("pipeline.stage", { applicationId: erased.applicationId }),
      await old("pipeline.stage", { applicationId: stranger.applicationId }),
      await old("pipeline.stage", { applicationId: "not-a-uuid" }),
    ];

    await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.key, "comms-log-link:%"));
    expect((await communicationLogCoverage()).linking).toBe(true);
    const start = new Date("2027-02-01T00:00:00Z");
    // One small batch a run, two runners at once, until it reports complete.
    let runs = 0;
    let filled = 0;
    while ((await communicationLogCoverage()).linking) {
      const results = await Promise.all([
        linkOutboxBacklog({ batch: 3, maxBatches: 1, now: start }),
        linkOutboxBacklog({ batch: 3, maxBatches: 1, now: start }),
      ]);
      filled += results[0] + results[1];
      expect((runs += 1)).toBeLessThan(500);
    }
    expect(runs).toBeGreaterThan(1);
    expect(filled).toBeGreaterThanOrEqual(linked.length);
    for (const id of linked) {
      const row = await rowOf(id);
      expect(row.candidateId).toBe(candidateId);
      expect(row.updatedAt).toEqual(stamp);
    }
    for (const id of unlinked) expect((await rowOf(id)).candidateId).toBeNull();
    expect((await rowOf(linked[0]!)).applicationId).toBe(applicationId);
    expect((await communicationLogCoverage()).since).toEqual(start);

    // Finished stays finished while the job keeps running...
    const later = await old("pipeline.stage", { applicationId });
    await linkOutboxBacklog({ now: new Date(start.getTime() + 60_000) });
    expect((await rowOf(later)).candidateId).toBeNull();
    // ...and starts over after a silence, as a rollback leaves.
    await linkOutboxBacklog({ now: new Date(start.getTime() + 3600_000) });
    expect((await rowOf(later)).candidateId).toBe(candidateId);
    expect((await communicationLogCoverage()).since).toEqual(start);
    await db.delete(emailOutbox).where(and(eq(emailOutbox.workspaceId, fx.workspaceId), like(emailOutbox.dedupeKey, "old:%")));
    await db.delete(signatureEnvelopes).where(eq(signatureEnvelopes.id, envelope!.id));
    await db.delete(offers).where(eq(offers.id, offerId));
  });
});
