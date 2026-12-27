import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import {
  applications,
  candidatePortalNotifications,
  db,
  emailOutbox,
  interviews,
  jobHiringTeam,
  offers,
  scorecards,
  workspaceSettings,
} from "@harly/db";

import { asCandidateSees } from "@/features/portal/rejection-visibility";
import { processEmailOutbox } from "@/lib/email/outbox-processor";
import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

// Real Postgres, permissions, transition core and outbox. Only the session and
// the mail provider are stubbed.

const session = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));
const provider = vi.hoisted(() => ({ sent: [] as string[] }));

vi.mock("@/features/workspaces/context", () => {
  const context = async () => ({
    organization: { id: session.workspaceId, name: "Fixture", slug: session.workspaceId },
    user: { id: session.userId, name: "Fixture", email: "fixture@example.test" },
    role: session.roleKey,
    roleKey: session.roleKey,
  });
  return { getWorkspaceContext: vi.fn(context), getWorkspaceContextOrNull: vi.fn(context) };
});
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendWorkspaceEmail: vi.fn(async (_workspaceId: string, options: { to: string }) => {
    provider.sent.push(options.to);
    return { messageId: `<${randomUUID()}@example.test>` };
  }),
}));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { decideReviewAction, startReviewAction, undoReviewAction } from "./actions";
import { loadReviewCard } from "./card";
import { saveReviewHoldAction } from "./hold-actions";
import { loadReviewSnapshot } from "./snapshot";
import type { DecisionResult, ReviewDecision } from "./shared";
import { resolveSearchActor } from "@/features/search/workspace-search";

const REJECT: ReviewDecision = {
  kind: "reject",
  reasonCode: "skills_mismatch",
  sendEmail: true,
  templateId: null,
};

describe.skipIf(!runPipelineIntegration)("review session", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  const members: string[] = [];

  function actAs(userId: string, roleKey: string) {
    session.workspaceId = fx.workspaceId;
    session.userId = userId;
    session.roleKey = roleKey;
  }

  async function setHold(minutes: number | null) {
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, reviewRejectionHoldMinutes: minutes })
      .onConflictDoUpdate({
        target: workspaceSettings.organizationId,
        set: { reviewRejectionHoldMinutes: minutes },
      });
  }

  const application = async (id: string) =>
    (await db.select().from(applications).where(eq(applications.id, id)))[0]!;

  const outbox = async (applicationId: string) =>
    db
      .select()
      .from(emailOutbox)
      .where(
        and(
          eq(emailOutbox.workspaceId, fx.workspaceId),
          sql`${emailOutbox.payload}->>'applicationId' = ${applicationId}`,
        ),
      );

  async function newApplication(stage: "applied" | "screening" = "screening") {
    return fx.addApplication({ stageId: fx.stages[stage]!.id });
  }

  async function decide(applicationId: string, decision: ReviewDecision): Promise<DecisionResult> {
    const row = await application(applicationId);
    return decideReviewAction({
      applicationId,
      expected: { stageId: row.currentStageId, status: row.status },
      decision,
    });
  }

  function accepted(result: DecisionResult) {
    if (!result.ok) throw new Error(`decision refused: ${result.reason} ${result.message ?? ""}`);
    return result;
  }

  async function asPortalSees(applicationId: string) {
    const [seen] = await asCandidateSees(fx.workspaceId, [await application(applicationId)]);
    return seen!;
  }

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    // The fixture's user is not a member until added.
    const owner = await addMember(fx.workspaceId, "owner", "owner");
    members.push(owner);
    fx.userId = owner;
    await db.insert(workspaceSettings).values({
      organizationId: fx.workspaceId,
      candidatePortalEnabled: true,
      portalShowApplicationStatus: true,
    });
  });

  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
    await removeUsers(members);
  });

  beforeEach(async () => {
    actAs(fx.userId, "owner");
    provider.sent.length = 0;
    await setHold(null);
  });

  it("holds a rejection for 10 minutes by default and tells the exact time the outbox holds", async () => {
    const { applicationId } = await newApplication();
    const before = await application(applicationId);

    const startedAt = Date.now();
    const result = accepted(await decide(applicationId, REJECT));

    const [row] = await outbox(applicationId);
    expect(row!.status).toBe("pending");
    expect(result.sendAt).toBe(row!.sendAt!.toISOString());
    expect(row!.sendAt!.getTime() - startedAt).toBeGreaterThan(9.5 * 60_000);
    expect(row!.sendAt!.getTime() - startedAt).toBeLessThan(10.5 * 60_000);
    expect(provider.sent).toEqual([]);
    // Secrecy: nothing the candidate reads has changed.
    expect(await asPortalSees(applicationId)).toMatchObject({
      status: "active",
      currentStageId: before.currentStageId,
    });
  });

  it("uses the configured hold and leaves rejections already made alone", async () => {
    const first = await newApplication();
    const second = await newApplication();
    accepted(await decide(first.applicationId, REJECT));
    const [held] = await outbox(first.applicationId);

    await setHold(90);
    const startedAt = Date.now();
    accepted(await decide(second.applicationId, REJECT));

    const [unchanged] = await outbox(first.applicationId);
    expect(unchanged!.sendAt).toEqual(held!.sendAt);
    const [longer] = await outbox(second.applicationId);
    expect(longer!.sendAt!.getTime() - startedAt).toBeGreaterThan(89 * 60_000);
    expect((await startReviewAction({ kind: "queue" })).holdMinutes).toBe(90);
  });

  it("sends at once with a hold of 0 and refuses to undo it", async () => {
    await setHold(0);
    const { applicationId } = await newApplication();

    const result = accepted(await decide(applicationId, REJECT));

    expect(result).toMatchObject({ emailed: true, sendAt: null });
    expect(provider.sent).toHaveLength(1);
    await expect(undoReviewAction({ applicationId, token: result.undo })).resolves.toEqual({
      ok: false,
      reason: "emailSent",
    });
    expect((await application(applicationId)).status).toBe("rejected");
  });

  it("is immediate without an email, and undo restores the stage", async () => {
    const { applicationId } = await newApplication();
    const before = await application(applicationId);

    const result = accepted(await decide(applicationId, { ...REJECT, sendEmail: false }));
    expect(result).toMatchObject({ emailed: false, sendAt: null });
    expect(await outbox(applicationId)).toEqual([]);
    expect((await asPortalSees(applicationId)).status).toBe("rejected");

    const undone = await undoReviewAction({ applicationId, token: result.undo });
    expect(undone).toMatchObject({ ok: true, stageChanged: false, portalMayHaveShown: true });
    expect(await application(applicationId)).toMatchObject({
      status: "active",
      currentStageId: before.currentStageId,
      rejectionReasonCode: null,
    });
  });

  it("undo cancels the held email and the portal notice and restores the stage", async () => {
    const { applicationId, candidateId } = await newApplication();
    const before = await application(applicationId);
    const result = accepted(await decide(applicationId, REJECT));

    const undone = await undoReviewAction({ applicationId, token: result.undo });

    expect(undone).toMatchObject({ ok: true, portalMayHaveShown: false });
    expect(await application(applicationId)).toMatchObject({
      status: "active",
      currentStageId: before.currentStageId,
    });
    expect((await outbox(applicationId)).map((row) => row.status)).toEqual(["cancelled"]);
    await expect(
      db
        .select()
        .from(candidatePortalNotifications)
        .where(eq(candidatePortalNotifications.candidateId, candidateId)),
    ).resolves.toEqual([]);
    // A second press does nothing.
    await expect(undoReviewAction({ applicationId, token: result.undo })).resolves.toEqual({
      ok: false,
      reason: "conflict",
    });
  });

  it("refuses to undo while the outbox is claiming the email", async () => {
    const { applicationId } = await newApplication();
    const result = accepted(await decide(applicationId, REJECT));
    const [row] = await outbox(applicationId);

    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let claimed!: () => void;
    const holding = new Promise<void>((resolve) => (claimed = resolve));
    const claim = db.transaction(async (tx) => {
      await tx
        .update(emailOutbox)
        .set({ status: "processing", lockedAt: new Date(), lockedBy: "worker" })
        .where(eq(emailOutbox.id, row!.id));
      claimed();
      await released;
    });
    await holding;
    let settled = false;
    const undo = undoReviewAction({ applicationId, token: result.undo }).finally(() => (settled = true));
    await new Promise((resolve) => setTimeout(resolve, 500));
    // It waits for the claim instead of deciding over it.
    expect(settled).toBe(false);
    release();
    await claim;

    await expect(undo).resolves.toEqual({ ok: false, reason: "emailSending" });
    expect((await application(applicationId)).status).toBe("rejected");
  });

  it("lets exactly one of the outbox and undo win at the boundary", async () => {
    const wins = { undo: 0, outbox: 0 };
    for (let round = 0; round < 12; round += 1) {
      const { applicationId } = await newApplication();
      const result = accepted(await decide(applicationId, REJECT));
      const [row] = await outbox(applicationId);
      await db
        .update(emailOutbox)
        .set({ sendAt: new Date(Date.now() - 1_000) })
        .where(eq(emailOutbox.id, row!.id));
      provider.sent.length = 0;

      const send = () => processEmailOutbox({ ids: [row!.id], workspaceId: fx.workspaceId });
      const undo = () => undoReviewAction({ applicationId, token: result.undo });
      const delayed = async <T>(run: () => Promise<T>) => {
        await new Promise((resolve) => setTimeout(resolve, 60));
        return run();
      };
      const [, undone] = await Promise.all(
        round % 3 === 0
          ? [send(), delayed(undo)]
          : round % 3 === 1
            ? [delayed(send), undo()]
            : [send(), undo()],
      );
      const [after] = await outbox(applicationId);
      const status = (await application(applicationId)).status;
      if ((undone as Awaited<ReturnType<typeof undo>>).ok) {
        wins.undo += 1;
        expect([status, after!.status, provider.sent.length]).toEqual(["active", "cancelled", 0]);
      } else {
        wins.outbox += 1;
        expect([status, after!.status, provider.sent.length]).toEqual(["rejected", "sent", 1]);
      }
    }
    expect(wins.undo).toBeGreaterThan(0);
    expect(wins.outbox).toBeGreaterThan(0);
  });

  it("decides once when the same decision arrives twice at the same time", async () => {
    const { applicationId } = await newApplication();
    const row = await application(applicationId);
    const input = {
      applicationId,
      expected: { stageId: row.currentStageId, status: row.status },
      decision: REJECT,
    };

    const results = await Promise.all([decideReviewAction(input), decideReviewAction(input)]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.find((result) => !result.ok)).toMatchObject({ reason: "conflict" });
    expect(await outbox(applicationId)).toHaveLength(1);
  });

  it("does not decide on someone another recruiter has moved", async () => {
    const { applicationId } = await newApplication("applied");
    const seen = await application(applicationId);
    accepted(await decide(applicationId, { kind: "move", toStageId: fx.stages.screening!.id, notifyCandidate: false }));

    await expect(
      decideReviewAction({
        applicationId,
        expected: { stageId: seen.currentStageId, status: "active" },
        decision: REJECT,
      }),
    ).resolves.toEqual({ ok: false, reason: "conflict" });
    expect((await application(applicationId)).status).toBe("active");
    await expect(loadReviewCard(await resolveSearchActor(), applicationId)).resolves.toMatchObject({
      stage: { id: fx.stages.screening!.id },
      lastChange: { isMe: true },
    });
  });

  it("moves quietly and undoes the move; an emailed move cannot be undone", async () => {
    const quiet = await newApplication("applied");
    const toScreening = { kind: "move", toStageId: fx.stages.screening!.id } as const;
    const first = accepted(await decide(quiet.applicationId, { ...toScreening, notifyCandidate: false }));
    expect(first.emailed).toBe(false);
    await expect(
      undoReviewAction({ applicationId: quiet.applicationId, token: first.undo }),
    ).resolves.toMatchObject({ ok: true, state: { stageId: fx.stages.applied!.id } });

    const told = await newApplication("applied");
    const second = accepted(await decide(told.applicationId, { ...toScreening, notifyCandidate: true }));
    expect(second.emailed).toBe(true);
    await expect(
      undoReviewAction({ applicationId: told.applicationId, token: second.undo }),
    ).resolves.toEqual({ ok: false, reason: "emailSent" });
    expect((await application(told.applicationId)).currentStageId).toBe(fx.stages.screening!.id);
  });

  it("asks before withdrawing a sent offer and says it cannot be restored", async () => {
    const { applicationId, candidateId } = await newApplication();
    await db.insert(offers).values({
      workspaceId: fx.workspaceId,
      applicationId,
      candidateId,
      jobId: fx.jobId,
      status: "sent",
      title: "Fixture offer",
      createdById: fx.userId,
    });

    await expect(decide(applicationId, REJECT)).resolves.toEqual({
      ok: false,
      reason: "offerNeedsConfirmation",
    });
    const result = accepted(
      await decide(applicationId, { ...REJECT, sendEmail: false, acknowledgeOfferWithdrawal: true }),
    );
    expect(result.withdrawnOffers).toBe(1);
    await expect(undoReviewAction({ applicationId, token: result.undo })).resolves.toMatchObject({
      ok: true,
      withdrawnOffers: 1,
    });
    const [offer] = await db.select().from(offers).where(eq(offers.applicationId, applicationId));
    expect(offer!.status).toBe("withdrawn");
  });

  it("only lets the person who decided undo it", async () => {
    const { applicationId } = await newApplication();
    const result = accepted(await decide(applicationId, REJECT));
    const admin = await addMember(fx.workspaceId, "admin", "second");
    members.push(admin);
    actAs(admin, "admin");

    await expect(undoReviewAction({ applicationId, token: result.undo })).resolves.toEqual({
      ok: false,
      reason: "conflict",
    });
    expect((await application(applicationId)).status).toBe("rejected");
  });

  it("enforces each action's permission", async () => {
    const manager = await addMember(fx.workspaceId, "hiring_manager", "manager");
    const viewer = await addMember(fx.workspaceId, "viewer", "viewer");
    members.push(manager, viewer);
    await db
      .insert(jobHiringTeam)
      .values({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId: manager });
    const { applicationId } = await newApplication("applied");

    actAs(viewer, "viewer");
    await expect(
      decide(applicationId, { kind: "move", toStageId: fx.stages.screening!.id, notifyCandidate: false }),
    ).resolves.toEqual({ ok: false, reason: "notAllowed" });

    actAs(manager, "hiring_manager");
    await expect(decide(applicationId, REJECT)).resolves.toEqual({ ok: false, reason: "notAllowed" });
    expect((await startReviewAction({ kind: "queue" })).rejection).toBeNull();
    await expect(loadReviewCard(await resolveSearchActor(), applicationId)).resolves.toMatchObject({
      can: { move: true, reject: false },
    });
    expect((await application(applicationId)).status).toBe("active");
  });

  it("hides other jobs and other workspaces, whatever ids are asked for", async () => {
    const scoped = await addMember(fx.workspaceId, "interviewer", "scoped");
    members.push(scoped);
    const mine = await newApplication();
    const elsewhere = await fx.addJob();
    const hidden = await fx.addApplication({
      jobId: elsewhere.jobId,
      stageId: elsewhere.stages.screening!.id,
    });
    const foreign = await other.addApplication({ stageId: other.stages.screening!.id });
    await db.insert(jobHiringTeam).values({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId: scoped });
    const ids = [mine.applicationId, hidden.applicationId, foreign.applicationId];

    actAs(scoped, "interviewer");
    const actor = await resolveSearchActor();
    const snapshot = await loadReviewSnapshot(actor, { kind: "ids", applicationIds: ids });
    expect(snapshot.items.map((item) => item.applicationId)).toEqual([mine.applicationId]);
    expect(snapshot.total).toBe(1);
    await expect(loadReviewCard(actor, hidden.applicationId)).resolves.toBeNull();
    await expect(loadReviewCard(actor, foreign.applicationId)).resolves.toBeNull();
    await expect(
      loadReviewSnapshot(actor, {
        kind: "stage",
        jobId: elsewhere.jobId,
        stageId: elsewhere.stages.screening!.id,
      }),
    ).resolves.toEqual({ items: [], total: 0, title: null });

    actAs(fx.userId, "owner");
    await expect(
      decideReviewAction({
        applicationId: foreign.applicationId,
        expected: { stageId: other.stages.screening!.id, status: "active" },
        decision: REJECT,
      }),
    ).resolves.toEqual({ ok: false, reason: "notAllowed" });
    await expect(
      undoReviewAction({
        applicationId: foreign.applicationId,
        token: {
          kind: "reject",
          rejectionId: randomUUID(),
          previous: { stageId: other.stages.screening!.id, status: "active" },
          current: { stageId: other.stages.screening!.id, status: "rejected" },
        },
      }),
    ).resolves.toEqual({ ok: false, reason: "notAllowed" });
  });

  it("shows my own scorecard only and lists what came before", async () => {
    const { applicationId, candidateId } = await newApplication();
    const colleague = await addMember(fx.workspaceId, "recruiter", "colleague");
    members.push(colleague);
    const base = {
      workspaceId: fx.workspaceId,
      candidateId,
      applicationId,
      stageId: fx.stages.screening!.id,
      stageName: fx.stages.screening!.name,
    };
    await db.insert(scorecards).values({ ...base, authorId: colleague, rating: "weak", comment: "theirs" });

    const actor = await resolveSearchActor();
    expect((await loadReviewCard(actor, applicationId))!.myScorecard).toBeNull();
    await db.insert(scorecards).values({ ...base, authorId: fx.userId, rating: "strong", comment: "mine" });

    const job = await fx.addJob();
    await db.insert(applications).values({
      workspaceId: fx.workspaceId,
      candidateId,
      jobId: job.jobId,
      currentStageId: job.stages.rejected!.id,
      status: "rejected",
      rejectionReasonCode: "skills_mismatch",
    });
    const card = (await loadReviewCard(actor, applicationId))!;
    expect(card.myScorecard).toEqual({ rating: "strong", comment: "mine" });
    expect(JSON.stringify(card)).not.toContain("theirs");
    expect(card.history).toEqual([
      expect.objectContaining({ status: "rejected", reasonLabel: "Skills mismatch" }),
    ]);
  });

  it("builds the stage, today and queue sources", async () => {
    const job = await fx.addJob();
    const stageId = job.stages.applied!.id;
    const first = await fx.addApplication({ jobId: job.jobId, stageId });
    const second = await fx.addApplication({ jobId: job.jobId, stageId });
    await db.update(applications).set({ pipelineOrder: 2 }).where(eq(applications.id, first.applicationId));
    await db.update(applications).set({ pipelineOrder: 1 }).where(eq(applications.id, second.applicationId));
    await db.insert(interviews).values({
      workspaceId: fx.workspaceId,
      applicationId: first.applicationId,
      candidateId: first.candidateId,
      jobId: job.jobId,
      scheduledAt: new Date(new Date().setUTCHours(23, 30, 0, 0)),
    });

    const actor = await resolveSearchActor();
    const stage = await loadReviewSnapshot(actor, { kind: "stage", jobId: job.jobId, stageId });
    expect(stage.items.map((item) => item.applicationId)).toEqual([
      second.applicationId,
      first.applicationId,
    ]);
    expect(stage.title).toContain(job.stages.applied!.name);
    const today = await loadReviewSnapshot(actor, { kind: "today" });
    expect(today.items.map((item) => item.applicationId)).toContain(first.applicationId);
    expect(today.items.map((item) => item.applicationId)).not.toContain(second.applicationId);
    const queue = await loadReviewSnapshot(actor, { kind: "queue" });
    expect(queue.items.length).toBeGreaterThan(0);
  });

  it("saves the hold only for people who may edit settings, within 0 to 1440", async () => {
    const save = (minutes: string) => {
      const form = new FormData();
      form.set("minutes", minutes);
      return saveReviewHoldAction(null, form);
    };
    const stored = async () =>
      (
        await db
          .select({ minutes: workspaceSettings.reviewRejectionHoldMinutes })
          .from(workspaceSettings)
          .where(eq(workspaceSettings.organizationId, fx.workspaceId))
      )[0]!.minutes;

    await expect(save("0")).resolves.toEqual({ ok: true });
    expect(await stored()).toBe(0);
    await expect(save("1441")).resolves.toMatchObject({ ok: false });
    await expect(save("-1")).resolves.toMatchObject({ ok: false });
    expect(await stored()).toBe(0);
    await expect(save("")).resolves.toEqual({ ok: true });
    expect(await stored()).toBeNull();

    const recruiter = await addMember(fx.workspaceId, "recruiter", "recruiter");
    members.push(recruiter);
    actAs(recruiter, "recruiter");
    await expect(save("5")).rejects.toThrow();
    expect(await stored()).toBeNull();
  });

  it("starts a 60 person session with a small payload and a few queries per card", async () => {
    const job = await fx.addJob();
    const stageId = job.stages.applied!.id;
    const ids: string[] = [];
    for (let index = 0; index < 60; index += 1) {
      ids.push((await fx.addApplication({ jobId: job.jobId, stageId })).applicationId);
    }
    const client = (db as unknown as { $client: { unsafe: (...args: unknown[]) => unknown } }).$client;
    const spy = vi.spyOn(client, "unsafe");
    const actor = await resolveSearchActor();

    spy.mockClear();
    const data = await startReviewAction({ kind: "stage", jobId: job.jobId, stageId });
    const startQueries = spy.mock.calls.length;
    spy.mockClear();
    const card = await loadReviewCard(actor, ids[0]!);
    const cardQueries = spy.mock.calls.length;
    spy.mockRestore();

    const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
    console.info(
      `60-person session: ${startQueries} queries, ${bytes(data)} bytes; card: ${cardQueries} queries, ${bytes(card)} bytes`,
    );
    expect(data.items).toHaveLength(60);
    expect(data.total).toBe(60);
    expect(bytes(data)).toBeLessThan(20_000);
    expect(cardQueries).toBeLessThan(20);
  });
});
