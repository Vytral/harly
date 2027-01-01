import { randomUUID } from "node:crypto";

import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  applicationStageHistory,
  applications,
  auditLogs,
  bulkOperationItems,
  bulkOperations,
  candidateTags,
  candidates,
  customRoles,
  db,
  domainEventOutbox,
  emailOutbox,
  emailSuppressions,
  talentConsents,
  jobHiringTeam,
  member,
  notifications,
  offers,
  poolEntries,
} from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";
import { addMember, removeUsers } from "@/test-support/member-fixture";

const crash = vi.hoisted(() => ({ after: null as number | null, calls: 0 }));

vi.mock("@/i18n/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
// A configured sender, without a provider: nothing here delivers.
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  getWorkspaceEmailSender: async () => ({}),
}));
vi.mock("./execute", async (importOriginal) => {
  const real = await importOriginal<typeof import("./execute")>();
  return {
    runItem: (job: Parameters<typeof real.runItem>[0]) => {
      crash.calls += 1;
      if (crash.after !== null && crash.calls > crash.after) throw new Error("the process died");
      return real.runItem(job);
    },
  };
});

const { prepareBulkEmail } = await import("@/features/candidates/bulk-email");
const { memberActor } = await import("./actor");
const { applicationTargets } = await import("./classify");
const { runItem } = await import("./execute");
const service = await import("./service");
const { runBulkTick, LEASE_MS } = await import("./worker");

describe.runIf(runPipelineIntegration)("bulk operations", { timeout: 90_000 }, () => {
  let fixture: PipelineFixture;
  let outsider: PipelineFixture;
  const users: string[] = [];

  const actorFor = async (userId: string, workspaceId = fixture.workspaceId) =>
    (await memberActor(workspaceId, userId))!;

  beforeAll(async () => {
    fixture = await createPipelineFixture();
    outsider = await createPipelineFixture();
    for (const one of [fixture, outsider]) {
      await db.insert(member).values({
        id: `member-${one.userId}`,
        organizationId: one.workspaceId,
        userId: one.userId,
        role: "owner",
        createdAt: new Date(),
      });
    }
  });

  afterAll(async () => {
    await fixture?.cleanup();
    await outsider?.cleanup();
    await removeUsers(users);
  });

  async function people(count: number, stage = "screening" as const, jobId?: string, stageId?: string) {
    const made = [];
    for (let index = 0; index < count; index += 1) {
      made.push(
        await fixture.addApplication({ stageId: stageId ?? fixture.stages[stage]!.id, jobId }),
      );
    }
    return made;
  }

  const ids = (made: { applicationId: string }[]) => made.map((one) => one.applicationId);

  async function run(userId: string, params: object, selection: object, key: string = randomUUID()) {
    const actor = await actorFor(userId);
    const preview = await service.previewBulk(actor, { params, selection });
    if (!preview.ok) throw new Error(preview.error);
    const started = await service.startBulk(actor, {
      params,
      ids: preview.value.ids,
      versions: preview.value.versions,
      idempotencyKey: key,
    });
    if (!started.ok) throw new Error(started.error);
    return { actor, preview: preview.value, id: started.value.operationId };
  }

  async function drain(id: string) {
    // By time, not by rounds: while another worker holds the operation a tick
    // returns at once, and twenty of those can pass before that worker is done.
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      await runBulkTick({ operationId: id });
      const [op] = await db.select().from(bulkOperations).where(eq(bulkOperations.id, id));
      if (!["queued", "running"].includes(op!.status)) return op!;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("did not finish");
  }

  const items = (id: string) =>
    db.select().from(bulkOperationItems).where(eq(bulkOperationItems.operationId, id));

  const rowsOf = (applicationIds: string[]) =>
    db.select().from(applications).where(inArray(applications.id, applicationIds));

  const outboxFor = (applicationIds: string[], kind = "pipeline.rejected") =>
    db
      .select()
      .from(emailOutbox)
      .where(
        and(
          eq(emailOutbox.kind, kind),
          inArray(sql`${emailOutbox.payload} ->> 'applicationId'`, applicationIds),
        ),
      );

  const rejectParams = { action: "reject", reasonCode: "other", sendEmail: true, emailDelayHours: 24 };

  it("previews by outcome, rejects once with the reason and one held email, and tells the team once", async () => {
    const reviewer = await addMember(fixture.workspaceId, "admin", "bulk-admin");
    users.push(reviewer);
    const open = await people(3);
    const [closed, offered] = await people(2);
    await db.update(applications).set({ status: "hired" }).where(eq(applications.id, closed!.applicationId));
    await db.insert(offers).values({
      workspaceId: fixture.workspaceId,
      applicationId: offered!.applicationId,
      candidateId: offered!.candidateId,
      jobId: fixture.jobId,
      status: "sent",
      title: "Offer",
      createdById: fixture.userId,
    });
    const all = [...open, closed!, offered!];

    const { preview, id } = await run(
      fixture.userId,
      { ...rejectParams, note: "internal" },
      { kind: "ids", applicationIds: ids(all) },
    );
    expect(preview).toMatchObject({ total: 5, eligible: 3, sentOffers: 1 });
    expect(Object.fromEntries(preview.skipped.map((s) => [s.reason, s.count]))).toEqual({ closed: 1, sentOffer: 1 });
    expect(preview.email).toMatchObject({ byDefault: 3 });
    // Nothing has happened yet.
    expect((await rowsOf(ids(open))).every((row) => row.status === "active")).toBe(true);

    const operation = await drain(id);
    expect(operation).toMatchObject({ status: "done", total: 5, succeeded: 3, skipped: 2, failed: 0 });
    const rejected = await rowsOf(ids(open));
    expect(rejected.map((row) => [row.status, row.rejectionReasonCode, row.rejectionNote])).toEqual(
      Array(3).fill(["rejected", "other", "internal"]),
    );
    expect((await rowsOf([offered!.applicationId]))[0]!.status).toBe("active");
    const mail = await outboxFor(ids(all));
    expect(mail).toHaveLength(3);
    expect(mail.every((row) => row.status === "pending" && row.sendAt! > new Date(Date.now() + 23 * 3_600_000))).toBe(true);

    await vi.waitFor(async () => {
      const told = await db.select().from(notifications).where(eq(notifications.userId, reviewer));
      expect(told.map((row) => row.type)).toContain("application.stage_changed");
    }, 20_000);
    // Time for a per-application notice to show up, if one were sent.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const told = await db.select().from(notifications).where(eq(notifications.userId, reviewer));
    expect(told.filter((row) => row.type.startsWith("application."))).toHaveLength(1);
    const own = await db.select().from(notifications).where(eq(notifications.userId, fixture.userId));
    expect(own.filter((row) => row.type === "bulk.completed" && row.href?.includes(id))).toHaveLength(1);
    const events = await db
      .select()
      .from(domainEventOutbox)
      .where(
        and(
          eq(domainEventOutbox.workspaceId, fixture.workspaceId),
          eq(domainEventOutbox.eventName, "bulk_operation.finished"),
          eq(domainEventOutbox.aggregateId, id),
        ),
      );
    expect(events).toHaveLength(1);
  });

  it("starts once for one confirmation and acts once with several workers", async () => {
    const made = await people(60);
    const key = randomUUID();
    const actor = await actorFor(fixture.userId);
    const selection = { kind: "ids", applicationIds: ids(made) };
    const params = { action: "move", toStageId: fixture.stages.interview!.id, notifyCandidate: true };
    const preview = await service.previewBulk(actor, { params, selection });
    if (!preview.ok) throw new Error(preview.error);
    const confirm = () =>
      service.startBulk(actor, {
        params,
        ids: preview.value.ids,
        versions: preview.value.versions,
        idempotencyKey: key,
      });
    const [first, second] = await Promise.all([confirm(), confirm()]);
    expect(first).toEqual(second);
    const id = first.ok ? first.value.operationId : "";

    await Promise.all([runBulkTick(), runBulkTick(), runBulkTick({ operationId: id })]);
    // A lease stolen mid-run changes nothing either.
    await db.update(bulkOperations).set({ lockedBy: null }).where(eq(bulkOperations.id, id));
    await Promise.all([drain(id), drain(id)]);

    const history = await db
      .select()
      .from(applicationStageHistory)
      .where(
        and(
          inArray(applicationStageHistory.applicationId, ids(made)),
          eq(applicationStageHistory.toStageId, fixture.stages.interview!.id),
        ),
      );
    expect(history).toHaveLength(60);
    expect(await outboxFor(ids(made), "pipeline.stage")).toHaveLength(60);
    expect((await items(id)).filter((item) => item.status === "done")).toHaveLength(60);
  });

  it("resumes after a dead worker's lease expires, without repeating anyone", async () => {
    const made = await people(6);
    const { id } = await run(fixture.userId, rejectParams, { kind: "ids", applicationIds: ids(made) });
    crash.calls = 0;
    crash.after = 2;
    await runBulkTick({ operationId: id });
    crash.after = null;
    // A process that died never released its lease.
    await db
      .update(bulkOperations)
      .set({ lockedBy: "dead", lockedAt: new Date() })
      .where(eq(bulkOperations.id, id));
    expect(await runBulkTick({ operationId: id })).toEqual({ processed: 0, finished: 0 });
    expect((await items(id)).filter((item) => item.status === "done")).toHaveLength(2);

    await db
      .update(bulkOperations)
      .set({ lockedAt: new Date(Date.now() - LEASE_MS - 1000) })
      .where(eq(bulkOperations.id, id));
    expect((await drain(id)).succeeded).toBe(6);
    expect(await outboxFor(ids(made))).toHaveLength(6);
  });

  it("checks each person again when their turn comes", async () => {
    const made = await people(3);
    const { id } = await run(fixture.userId, rejectParams, { kind: "ids", applicationIds: ids(made) });
    await db
      .update(applications)
      .set({ currentStageId: fixture.stages.interview!.id })
      .where(eq(applications.id, made[0]!.applicationId));
    await db.update(candidates).set({ anonymizedAt: new Date() }).where(eq(candidates.id, made[1]!.candidateId));
    await drain(id);
    const reasons = new Map((await items(id)).map((item) => [item.applicationId, item.reasonCode ?? item.status]));
    expect(made.map((one) => reasons.get(one.applicationId))).toEqual(["changed", "anonymized", "done"]);
  });

  it("stops acting for someone whose permission or membership is gone", async () => {
    const recruiter = await addMember(fixture.workspaceId, "admin", "bulk-leaver");
    users.push(recruiter);
    const made = await people(3);
    const { id, actor } = await run(recruiter, rejectParams, { kind: "ids", applicationIds: ids(made) });
    await db.update(member).set({ status: "suspended" }).where(eq(member.userId, recruiter));
    const operation = await drain(id);
    expect(operation.status).toBe("failed");
    expect((await items(id)).map((item) => item.reasonCode)).toEqual(Array(3).fill("notAllowed"));
    expect((await rowsOf(ids(made))).every((row) => row.status === "active")).toBe(true);
    // The stale session may still ask; the run would refuse again.
    expect(await service.retryBulk({ ...actor, permissions: [] }, id)).toBe(false);
  });

  it("keeps runs to their creator and their workspace, and names nobody outside it", async () => {
    const theirs = await outsider.addApplication({ stageId: outsider.stages.screening!.id });
    const [mine] = await people(1);
    const actor = await actorFor(fixture.userId);
    const preview = await service.previewBulk(actor, {
      params: rejectParams,
      selection: { kind: "ids", applicationIds: [mine!.applicationId, theirs.applicationId] },
    });
    expect(preview).toMatchObject({ ok: true, value: { total: 1, ids: [mine!.applicationId] } });
    expect(preview.ok && preview.value.skipped.flatMap((s) => s.names)).toEqual([]);
    const forged = await service.startBulk(actor, {
      params: rejectParams,
      ids: [theirs.applicationId],
      versions: [0],
      idempotencyKey: randomUUID(),
    });
    expect(forged).toEqual({ ok: false, error: "nothingToDo" });

    const { id } = await run(fixture.userId, { action: "pool" }, { kind: "ids", candidateIds: [mine!.candidateId] });
    const stranger = await actorFor(outsider.userId, outsider.workspaceId);
    expect(await service.getBulk(stranger, id)).toBeNull();
    expect(await service.getBulkRows(stranger, id)).toEqual([]);
    expect(await service.cancelBulk(stranger, id)).toBe(false);
    expect(await service.undoBulk(stranger, id)).toEqual({ ok: false, error: "notFound" });
  });

  it("freezes a filter selection at the preview", async () => {
    const job = await fixture.addJob();
    const made = await people(2, "screening", job.jobId, job.stages.screening!.id);
    const actor = await actorFor(fixture.userId);
    const selection = { kind: "pipeline", jobId: job.jobId, stageId: null, search: "" };
    const params = { action: "tag", label: "shortlist" };
    const preview = await service.previewBulk(actor, { params, selection });
    if (!preview.ok) throw new Error(preview.error);
    expect(preview.value.eligible).toBe(2);
    const [late] = await people(1, "screening", job.jobId, job.stages.screening!.id);
    const started = await service.startBulk(actor, {
      params,
      ids: preview.value.ids,
      versions: preview.value.versions,
      idempotencyKey: randomUUID(),
    });
    await drain(started.ok ? started.value.operationId : "");
    const tagged = await db
      .select({ candidateId: candidateTags.candidateId })
      .from(candidateTags)
      .where(inArray(candidateTags.candidateId, [...made, late!].map((one) => one.candidateId)));
    expect(tagged.map((row) => row.candidateId).sort()).toEqual(made.map((one) => one.candidateId).sort());

    const again = await service.previewBulk(actor, { params, selection });
    expect(again.ok && again.value.skipped.map((s) => [s.reason, s.count])).toEqual([["alreadyTagged", 2]]);
  });

  it("stops on request and retries only what failed", async () => {
    const made = await people(3);
    const { id, actor } = await run(fixture.userId, { action: "pool" }, { kind: "ids", applicationIds: ids(made) });
    expect(await service.cancelBulk(actor, id)).toBe(true);
    const [stopped] = await db.select().from(bulkOperations).where(eq(bulkOperations.id, id));
    expect(stopped).toMatchObject({ status: "canceled", skipped: 3, succeeded: 0 });
    expect(await runBulkTick({ operationId: id })).toEqual({ processed: 0, finished: 0 });
    expect(await service.retryBulk(actor, id)).toBe(false);

    const [first] = await items(id);
    await db
      .update(bulkOperationItems)
      .set({ status: "failed", reasonCode: "error" })
      .where(eq(bulkOperationItems.id, first!.id));
    expect(await service.retryBulk(actor, id)).toBe(true);
    expect(await drain(id)).toMatchObject({ status: "done", succeeded: 1, skipped: 2, failed: 0 });
    const pooled = await db
      .select()
      .from(poolEntries)
      .where(inArray(poolEntries.candidateId, made.map((one) => one.candidateId)));
    expect(pooled).toHaveLength(1);
  });

  it("undoes a rejection quietly, and not once its email has left", async () => {
    const made = await people(2);
    const { id, actor } = await run(fixture.userId, rejectParams, { kind: "ids", applicationIds: ids(made) });
    await drain(id);
    expect((await service.getBulk(actor, id))!.undo).toBe("available");
    const undone = await service.undoBulk(actor, id);
    if (!undone.ok) throw new Error(undone.error);
    expect(await service.undoBulk(actor, id)).toEqual(undone);
    await drain(undone.value.operationId);
    const rows = await rowsOf(ids(made));
    expect(rows.map((row) => [row.status, row.currentStageId])).toEqual(
      Array(2).fill(["active", fixture.stages.screening!.id]),
    );
    expect((await outboxFor(ids(made))).map((row) => row.status)).toEqual(["cancelled", "cancelled"]);
    expect((await items(id)).map((item) => item.status)).toEqual(["undone", "undone"]);
    expect((await service.getBulk(actor, id))!.undo).toBe("none");

    const sent = await people(1);
    const second = await run(fixture.userId, rejectParams, { kind: "ids", applicationIds: ids(sent) });
    await drain(second.id);
    const [mail] = await outboxFor(ids(sent));
    await db.update(emailOutbox).set({ status: "sent", sentAt: new Date() }).where(eq(emailOutbox.id, mail!.id));
    expect((await service.getBulk(actor, second.id))!.undo).toBe("emailSent");
    expect(await service.undoBulk(actor, second.id)).toEqual({ ok: false, error: "emailSent" });
  });

  it("undoes a move only where the application is still where it was left", async () => {
    const made = await people(2);
    const { id, actor } = await run(
      fixture.userId,
      { action: "move", toStageId: fixture.stages.interview!.id, notifyCandidate: false },
      { kind: "ids", applicationIds: ids(made) },
    );
    await drain(id);
    await db
      .update(applications)
      .set({ currentStageId: fixture.stages.offer!.id })
      .where(eq(applications.id, made[1]!.applicationId));
    const undone = await service.undoBulk(actor, id);
    if (!undone.ok) throw new Error(undone.error);
    expect(await drain(undone.value.operationId)).toMatchObject({ succeeded: 1, skipped: 1 });
    const rows = new Map((await rowsOf(ids(made))).map((row) => [row.id, row.currentStageId]));
    expect(made.map((one) => rows.get(one.applicationId))).toEqual([
      fixture.stages.screening!.id,
      fixture.stages.offer!.id,
    ]);
  });

  it("assigns an owner with one notice", async () => {
    const owner = await addMember(fixture.workspaceId, "admin", "bulk-owner");
    users.push(owner);
    const made = await people(4);
    const { id } = await run(fixture.userId, { action: "owner", ownerId: owner }, { kind: "ids", applicationIds: ids(made) });
    expect(await drain(id)).toMatchObject({ succeeded: 4 });
    expect((await rowsOf(ids(made))).every((row) => row.ownerId === owner)).toBe(true);
    const told = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, owner), eq(notifications.type, "application.assigned")));
    expect(told).toHaveLength(1);
  });

  it("emails each person at most once and leaves out whoever is not ready to hear from the team", async () => {
    const made = await people(4);
    const held = await run(fixture.userId, rejectParams, { kind: "ids", applicationIds: [made[0]!.applicationId] });
    await drain(held.id);
    const [suppressed] = await db.select().from(candidates).where(eq(candidates.id, made[1]!.candidateId));
    await db.insert(emailSuppressions).values({
      workspaceId: fixture.workspaceId,
      email: suppressed!.email,
      reason: "unsubscribe",
    });
    const params = { action: "email", subject: "News", body: "Hello {{candidate_first_name}}" };
    const selection = { kind: "ids", candidateIds: made.map((one) => one.candidateId) };
    const { id, preview } = await run(fixture.userId, params, selection);
    // The composer for a few people leaves the same two out, in one count.
    const composed = await prepareBulkEmail({
      workspaceId: fixture.workspaceId,
      actor: await actorFor(fixture.userId),
      candidateIds: made.map((one) => one.candidateId),
      subject: "News",
      body: "Hello",
      companyName: "Company",
      senderName: "Sender",
    });
    expect(composed.skipped).toEqual({ sample: 0, suppressed: 2, consentEnded: 0, missingValue: 0 });
    // A held rejection and a blocked address are one reason, told apart by nobody.
    expect(preview.skipped.map((s) => [s.reason, s.count])).toEqual([["cannotEmail", 2]]);
    await Promise.all([drain(id), drain(id)]);
    await db.update(bulkOperations).set({ status: "queued", lockedBy: null }).where(eq(bulkOperations.id, id));
    await db.update(bulkOperationItems).set({ status: "pending" }).where(
      and(eq(bulkOperationItems.operationId, id), eq(bulkOperationItems.status, "done")),
    );
    // Even an item run again queues no second email.
    await drain(id);
    const queued = await db
      .select()
      .from(emailOutbox)
      .where(sql`${emailOutbox.dedupeKey} like ${`bulk-candidate:${id}:%`}`);
    expect(queued.map((row) => (row.payload as { candidateId: string }).candidateId).sort()).toEqual(
      [made[2]!.candidateId, made[3]!.candidateId].sort(),
    );
  });

  it("leaves out whoever withdrew consent, unless an application of theirs is active", async () => {
    const [active, closed] = await people(2);
    await db.update(applications).set({ status: "withdrawn" }).where(eq(applications.id, closed!.applicationId));
    for (const one of [active!, closed!]) {
      await db.insert(talentConsents).values({
        workspaceId: fixture.workspaceId,
        candidateId: one.candidateId,
        purpose: "talent_pool",
        textVersion: "1",
        textHash: "hash",
        locale: "en",
        source: "portal",
        expiresAt: new Date(Date.now() + 3_600_000),
        withdrawnAt: new Date(),
      });
    }
    const selection = { kind: "ids", candidateIds: [active!.candidateId, closed!.candidateId] };
    const email = { action: "email", subject: "News", body: "Hello" };
    const actor = await actorFor(fixture.userId);
    for (const [params, count] of [[email, 1], [{ ...email, talentPool: true }, 2]] as const) {
      const preview = await service.previewBulk(actor, { params, selection });
      expect(preview.ok && preview.value.skipped.map((s) => [s.reason, s.count])).toEqual([["consentEnded", count]]);
    }
  });

  it("keeps a restricted role inside its jobs, from the preview to the result", async () => {
    const roleKey = `bulk-assigned-${randomUUID().slice(0, 8)}`;
    await db.insert(customRoles).values({
      workspaceId: fixture.workspaceId,
      key: roleKey,
      name: "Mover, assigned jobs",
      permissions: ["candidates:view", "candidates:move"],
      scope: { jobAccess: "assigned", departments: [], regions: [] },
    });
    const manager = await addMember(fixture.workspaceId, roleKey, "bulk-mover");
    users.push(manager);
    const hidden = await fixture.addJob();
    await db.insert(jobHiringTeam).values({
      workspaceId: fixture.workspaceId,
      jobId: fixture.jobId,
      userId: manager,
      role: "hiring_manager",
    });
    const [visible] = await people(1);
    const [secret] = await people(1, "screening", hidden.jobId, hidden.stages.screening!.id);
    const actor = await actorFor(manager);
    const params = { action: "move", toStageId: fixture.stages.interview!.id };
    const preview = await service.previewBulk(actor, {
      params,
      selection: { kind: "ids", applicationIds: ids([visible!, secret!]) },
    });
    expect(preview).toMatchObject({ ok: true, value: { total: 1, ids: [visible!.applicationId] } });
    const filtered = await service.previewBulk(actor, { params, selection: { kind: "directory", search: "" } });
    expect(filtered.ok && filtered.value.ids).not.toContain(secret!.applicationId);
    expect(
      await service.previewBulk(actor, { params: rejectParams, selection: { kind: "directory", search: "" } }),
    ).toEqual({ ok: false, error: "notAllowed" });
  });

  it("lets an owner or admin see, stop and undo someone else's run, and tells its author", async () => {
    const author = await addMember(fixture.workspaceId, "recruiter", "bulk-author");
    const bystander = await addMember(fixture.workspaceId, "recruiter", "bulk-bystander");
    users.push(author, bystander);
    const made = await people(3);
    const move = { action: "move", toStageId: fixture.stages.interview!.id, notifyCandidate: false };
    const { id } = await run(author, move, { kind: "ids", applicationIds: ids(made) });
    const admin = await actorFor(fixture.userId);
    const peer = await actorFor(bystander);

    expect((await service.listBulk(peer)).map((view) => view.id)).not.toContain(id);
    expect(await service.getBulk(peer, id)).toBeNull();
    expect(await service.cancelBulk(peer, id)).toBe(false);

    expect((await service.listBulk(admin)).find((view) => view.id === id)).toMatchObject({
      action: "move",
      total: 3,
      startedBy: { self: false, name: "Test bulk-author" },
    });
    expect(await service.cancelBulk(admin, id)).toBe(true);
    expect(await service.retryBulk(admin, id)).toBe(false);
    const [stopped] = await db.select().from(bulkOperations).where(eq(bulkOperations.id, id));
    expect(stopped!.status).toBe("canceled");
    const audit = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.resourceId, id), eq(auditLogs.action, "bulk_operation.stopped")));
    expect(audit.map((row) => row.actorId)).toEqual([fixture.userId]);
    const told = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, author), eq(notifications.type, "bulk.stopped")));
    expect(told).toHaveLength(1);
    expect((await service.getBulkRows(admin, id)).map((row) => row.name).every(Boolean)).toBe(true);

    const finished = await run(author, move, { kind: "ids", applicationIds: ids(made) });
    await drain(finished.id);
    // Undo needs the permission the action needs, whoever supervises.
    const without = { ...admin, permissions: admin.permissions.filter((p) => p !== "candidates:move") };
    expect((await service.getBulk(without, finished.id))!.undo).toBe("none");
    expect(await service.undoBulk(without, finished.id)).toEqual({ ok: false, error: "notAllowed" });
    const [mine, theirs] = await Promise.all([
      service.undoBulk(admin, finished.id),
      service.undoBulk(await actorFor(author), finished.id),
    ]);
    expect(mine).toEqual(theirs);
    if (!mine.ok) throw new Error(mine.error);
    expect(await drain(mine.value.operationId)).toMatchObject({ succeeded: 3 });
  });

  it("stops the run of a member removed while it is going", async () => {
    const author = await addMember(fixture.workspaceId, "admin", "bulk-removed");
    users.push(author);
    const made = await people(4);
    const { id } = await run(author, { action: "pool" }, { kind: "ids", applicationIds: ids(made) });
    crash.calls = 0;
    crash.after = 1;
    await runBulkTick({ operationId: id });
    crash.after = null;
    await db.delete(member).where(eq(member.userId, author));

    expect(await drain(id)).toMatchObject({ status: "failed", succeeded: 1, failed: 3 });
    expect((await items(id)).map((item) => item.reasonCode).filter(Boolean)).toEqual(Array(3).fill("notAllowed"));
  });

  it("acts once on an item a stalled worker still holds, even after the change was put back", async () => {
    const [one] = await people(1);
    const params = { action: "move" as const, toStageId: fixture.stages.interview!.id, notifyCandidate: true };
    const { id, actor } = await run(fixture.userId, params, { kind: "ids", applicationIds: [one!.applicationId] });
    await db.update(bulkOperations).set({ status: "running" }).where(eq(bulkOperations.id, id));
    const [operation] = await db.select().from(bulkOperations).where(eq(bulkOperations.id, id));
    const [item] = await items(id);
    const [target] = await applicationTargets(actor, [{ candidateId: null, applicationId: one!.applicationId }]);
    const held = { operation: operation!, params, actor, item: item!, target: target! };

    crash.after = null;
    await runItem(held);
    await db
      .update(applications)
      .set({ currentStageId: fixture.stages.screening!.id })
      .where(eq(applications.id, one!.applicationId));
    await runItem(held);

    expect((await rowsOf([one!.applicationId]))[0]!.currentStageId).toBe(fixture.stages.screening!.id);
    const history = await db
      .select()
      .from(applicationStageHistory)
      .where(
        and(
          eq(applicationStageHistory.applicationId, one!.applicationId),
          eq(applicationStageHistory.toStageId, fixture.stages.interview!.id),
        ),
      );
    expect(history).toHaveLength(1);
    expect(await outboxFor([one!.applicationId], "pipeline.stage")).toHaveLength(1);
    const events = await db
      .select()
      .from(domainEventOutbox)
      .where(
        and(
          eq(domainEventOutbox.aggregateId, one!.applicationId),
          eq(domainEventOutbox.eventName, "application.stage_changed"),
        ),
      );
    expect(events).toHaveLength(1);
  });

  it("offers move targets only when the selection is one job", async () => {
    const other = await fixture.addJob();
    const [here] = await people(1);
    const [there] = await people(1, "screening", other.jobId, other.stages.screening!.id);
    const actor = await actorFor(fixture.userId);
    const stagesFor = async (made: { applicationId: string }[]) =>
      (await service.moveStages(actor, { kind: "ids", applicationIds: ids(made) })).map((stage) => stage.id);
    expect(await stagesFor([here!])).toContain(fixture.stages.interview!.id);
    expect(await stagesFor([here!])).not.toContain(fixture.stages.rejected!.id);
    expect(await stagesFor([here!, there!])).toEqual([]);
  });
});
