/**
 * The matrix proves a workspace with no rule behaves as before. This one stores
 * a rule and drives the same real entry points.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray, sql } from "drizzle-orm";

import {
  activityEvents,
  applications,
  applicationStageHistory,
  db,
  emailOutbox,
  jobs,
  jobStages,
  member,
  workspaceSettings,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "" }));
const session = () => ({
  organization: { id: ctx.workspaceId, name: "Fixture", slug: "fixture" },
  user: { id: ctx.userId, email: "fixture@example.test", name: "Fixture" },
  role: "owner",
  roleKey: "owner",
});
const provider = vi.hoisted(() => ({ send: vi.fn() }));

vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/webhooks/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/webhooks/emit")>()),
  emitWebhookEvent: vi.fn(async () => undefined),
}));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
  emitRealtimeInvalidation: vi.fn(async () => undefined),
}));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendWorkspaceEmail: provider.send,
}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: async () => session(),
  getWorkspaceContextOrNull: async () => session(),
}));
vi.mock("@/features/workspaces/permissions-server", async () => {
  const { PERMISSIONS, unrestrictedRoleScope } = await import("@/features/workspaces/permissions");
  const allow = async () => session();
  return {
    requirePermission: allow,
    requireJobPermission: allow,
    requireApplicationPermission: allow,
    requireCandidatePermission: allow,
    requireOfferPermission: allow,
    requireInterviewPermission: allow,
    getActorPermissions: async () => [...PERMISSIONS],
    getRolePolicy: async () => ({ permissions: [...PERMISSIONS], scope: unrestrictedRoleScope() }),
  };
});
vi.mock("@/features/pipeline/session-actor", () => ({
  sessionTransitionActor: async () => allowAllActor(ctx.userId),
}));

import { decide, decideMany } from "./decide";
import { moveApplicationStageForApi, setApplicationStatusForWorkflow } from "@/features/applications/service";
import { TransitionError, transitionApplications } from "@/features/applications/transitions";
import { bulkMoveApplications, emailCandidateStageUpdate, moveApplicationStage } from "@/features/pipeline/actions";
import { cancelScheduledStageEmail } from "@/features/pipeline/stage-notify";
import { processEmailOutbox } from "@/lib/email/outbox-processor";

import { prepareRow, runRow } from "./testing/stage-email-harness";
import type { MatrixRow, MatrixSurface } from "./testing/stage-email-matrix";

type Mode = "never" | "ask" | "automatic";
type Level = "workspace" | "job" | "stage";
type Outcome = "silent" | "now" | "graced" | "refused";

/** Surface and explicit answer, to what each mode does with a forward move. */
const MOVES: [MatrixSurface, boolean | undefined, Record<Mode, Outcome>][] = [
  ["dashboard", undefined, { never: "silent", ask: "silent", automatic: "graced" }],
  ["dashboard", true, { never: "refused", ask: "now", automatic: "graced" }],
  ["dashboard", false, { never: "silent", ask: "silent", automatic: "silent" }],
  ["api", undefined, { never: "silent", ask: "silent", automatic: "graced" }],
  ["mcp", undefined, { never: "silent", ask: "silent", automatic: "graced" }],
  ["automation", undefined, { never: "silent", ask: "silent", automatic: "graced" }],
  ["ai_chat", undefined, { never: "silent", ask: "silent", automatic: "silent" }],
];

const CASES = (["workspace", "job", "stage"] as const).flatMap((level) =>
  (["never", "ask", "automatic"] as const).flatMap((mode) =>
    MOVES.map(([surface, send, expected]) => ({
      name: `${level} ${mode} | ${surface} | ${send === undefined ? "no choice" : `send=${send}`}`,
      level,
      mode,
      surface,
      send,
      outcome: expected[mode],
    })),
  ),
);

describe.skipIf(!runPipelineIntegration)("stage email rules (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.userId;
    await db.insert(member).values({
      id: `member-${fx.userId}`,
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "owner",
      createdAt: new Date(),
    });
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(async () => {
    provider.send.mockReset().mockResolvedValue({ messageId: "sent@example.test" });
    await setWorkspace(null);
  });

  async function setWorkspace(policy: Mode | null) {
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, stageEmailPolicy: policy })
      .onConflictDoUpdate({
        target: workspaceSettings.organizationId,
        set: { stageEmailPolicy: policy },
      });
  }

  async function store(level: Level, mode: Mode, jobId: string, stageId: string) {
    // The broader levels hold a different rule, so the test shows which one wins.
    // Never "never", which is a ceiling and would win over what is below it.
    const other: Mode = mode === "automatic" ? "ask" : "automatic";
    await setWorkspace(level === "workspace" ? mode : other);
    await db
      .update(jobs)
      .set({ stageEmailMode: level === "job" ? mode : level === "stage" ? other : null })
      .where(eq(jobs.id, jobId));
    await db
      .update(jobStages)
      .set({ emailMode: level === "stage" ? mode : null })
      .where(eq(jobStages.id, stageId));
  }

  const rowsOf = (applicationId: string) =>
    db
      .select()
      .from(emailOutbox)
      .where(
        and(
          eq(emailOutbox.workspaceId, fx.workspaceId),
          sql`${emailOutbox.payload}->>'applicationId' = ${applicationId}`,
        ),
      )
      .orderBy(asc(emailOutbox.createdAt));
  const stageOf = async (applicationId: string) =>
    (
      await db
        .select({ stage: applications.currentStageId, status: applications.status })
        .from(applications)
        .where(eq(applications.id, applicationId))
    )[0]!;
  const decisionOf = async (applicationId: string) =>
    (
      await db
        .select({ metadata: activityEvents.metadata })
        .from(activityEvents)
        .where(and(eq(activityEvents.entityId, applicationId), eq(activityEvents.type, "stage.changed")))
        .orderBy(asc(activityEvents.createdAt))
    ).map((row) => (row.metadata as { candidateEmail?: unknown }).candidateEmail);
  const add = () => fx.addApplication({ stageId: fx.stages.screening!.id });
  const automatic = async () => {
    await setWorkspace("automatic");
  };
  const to = (applicationId: string, kind: "screening" | "interview" | "offer", notifyCandidate?: boolean) =>
    moveApplicationStage({
      workspaceId: fx.workspaceId,
      applicationId,
      fromStageId: null,
      toStageId: fx.stages[kind]!.id,
      ...(notifyCandidate === undefined ? {} : { notifyCandidate }),
    });
  const cancel = (applicationId: string, workspaceId = fx.workspaceId) =>
    cancelScheduledStageEmail({ workspaceId, actor: allowAllActor(fx.userId), target: { applicationId } });

  it.each(CASES.map((item) => [item.name, item] as const))("%s", async (_name, item) => {
    const row: MatrixRow = {
      name: item.name,
      surface: item.surface,
      action: "move",
      from: "screening",
      to: "interview",
      send: item.send,
      emails: [null],
    };
    const prepared = await prepareRow(fx, row);
    const { applicationId } = prepared.applications[0]!;
    await store(item.level, item.mode, prepared.jobId, prepared.stageIds.interview!);
    const start = Date.now();
    const observed = await runRow(fx, prepared, async () => undefined);

    const [email] = await rowsOf(applicationId);
    const got: Outcome = observed.refused
      ? "refused"
      : !email
        ? "silent"
        : email.sendAt
          ? "graced"
          : "now";
    expect(got).toBe(item.outcome);
    expect((await stageOf(applicationId)).stage).toBe(
      prepared.stageIds[item.outcome === "refused" ? "screening" : "interview"],
    );
    if (email?.sendAt) {
      expect(Math.round((email.sendAt.getTime() - start) / 60_000)).toBe(2);
    }
    expect(await decisionOf(applicationId)).toEqual(
      item.outcome === "refused"
        ? []
        : [expect.objectContaining({ send: item.outcome !== "silent" })],
    );
  });

  describe("never", () => {
    beforeEach(async () => {
      await setWorkspace("never");
    });

    it("refuses a whole bulk move that asks to send, leaving no trace", async () => {
      const ids = [(await add()).applicationId, (await add()).applicationId];
      const history = () =>
        db.select().from(applicationStageHistory).where(inArray(applicationStageHistory.applicationId, ids));
      const before = (await history()).length;

      const result = await bulkMoveApplications({
        workspaceId: fx.workspaceId,
        applicationIds: ids,
        toStageId: fx.stages.interview!.id,
        notifyCandidate: true,
      });

      expect(result).toMatchObject({ success: false, code: "stage_emails_disabled" });
      expect((await history()).length).toBe(before);
      for (const id of ids) {
        expect((await stageOf(id)).stage).toBe(fx.stages.screening!.id);
        expect(await rowsOf(id)).toEqual([]);
        expect(await decisionOf(id)).toEqual([]);
      }
    });

    it("refuses an explicit send from the API and from a workflow reactivation", async () => {
      const moved = await add();
      await expect(
        moveApplicationStageForApi({
          workspaceId: fx.workspaceId,
          applicationId: moved.applicationId,
          actor: allowAllActor(fx.userId),
          toStageId: fx.stages.interview!.id,
          notifyCandidate: true,
        }),
      ).rejects.toMatchObject({ status: 422 });
      expect((await stageOf(moved.applicationId)).stage).toBe(fx.stages.screening!.id);

      const rejected = await add();
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor: allowAllActor(fx.userId),
        applicationIds: [rejected.applicationId],
        transition: { kind: "reject", rejection: { reasonCode: "other", sendEmail: false } },
      });
      const reopen = (sendEmail?: boolean) =>
        setApplicationStatusForWorkflow({
          workspaceId: fx.workspaceId,
          applicationId: rejected.applicationId,
          actor: allowAllActor(fx.userId),
          status: "active",
          sendEmail,
        });
      await expect(reopen(true)).rejects.toMatchObject({ status: 422 });
      expect((await stageOf(rejected.applicationId)).status).toBe("rejected");
      await reopen();
      expect((await stageOf(rejected.applicationId)).status).toBe("active");
      expect(await rowsOf(rejected.applicationId)).toEqual([]);
    });

    it("refuses with the typed error, and to email after a quiet move", async () => {
      const { applicationId } = await add();
      await expect(
        transitionApplications({
          workspaceId: fx.workspaceId,
          actor: allowAllActor(fx.userId),
          applicationIds: [applicationId],
          transition: { kind: "move", toStageId: fx.stages.interview!.id, notifyCandidate: true },
        }),
      ).rejects.toEqual(expect.objectContaining({ code: "stage_emails_disabled" }));
      await to(applicationId, "interview");
      expect(
        await emailCandidateStageUpdate({
          workspaceId: fx.workspaceId,
          applicationId,
          stageId: fx.stages.interview!.id,
        }),
      ).toMatchObject({ success: false, code: "stage_emails_disabled" });
      expect(await rowsOf(applicationId)).toEqual([]);
    });

    it("leaves the rejection email to its own choice", async () => {
      const { applicationId } = await add();
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor: allowAllActor(fx.userId),
        applicationIds: [applicationId],
        transition: { kind: "reject", rejection: { reasonCode: "other", sendEmail: true } },
      });
      expect((await rowsOf(applicationId)).map((row) => row.kind)).toEqual(["pipeline.rejected"]);
    });
  });

  describe("automatic", () => {
    beforeEach(automatic);

    const statuses = async (applicationId: string) => (await rowsOf(applicationId)).map((row) => row.status);
    const due = (applicationId: string) =>
      db
        .update(emailOutbox)
        .set({ sendAt: new Date(Date.now() - 1000) })
        .where(sql`${emailOutbox.payload}->>'applicationId' = ${applicationId}`);

    it("queues one email however often the move is repeated", async () => {
      const { applicationId } = await add();
      await to(applicationId, "interview");
      await to(applicationId, "interview");
      expect(await statuses(applicationId)).toEqual(["pending"]);
    });

    it("emails nothing about a change that fails or was decided on a stale state", async () => {
      const { applicationId } = await add();
      const move = (extra: Partial<Parameters<typeof transitionApplications>[0]>) =>
        transitionApplications({
          workspaceId: fx.workspaceId,
          actor: allowAllActor(fx.userId),
          applicationIds: [applicationId],
          transition: { kind: "move", toStageId: fx.stages.interview!.id, notifyCandidate: true },
          ...extra,
        });
      await expect(
        move({
          inTransaction: async () => {
            throw new Error("later write failed");
          },
        }),
      ).rejects.toThrow("later write failed");
      await expect(
        move({ expected: { stageId: fx.stages.offer!.id, status: "active" } }),
      ).rejects.toThrow("changed since");
      expect(await rowsOf(applicationId)).toEqual([]);
      expect((await stageOf(applicationId)).stage).toBe(fx.stages.screening!.id);
    });

    it("replaces the scheduled email on a second move", async () => {
      const { applicationId } = await add();
      await to(applicationId, "interview");
      await to(applicationId, "offer", true);
      expect(await statuses(applicationId)).toEqual(["cancelled", "pending"]);
    });

    it("does not bring a replaced email back when the application returns", async () => {
      const { applicationId } = await add();
      await to(applicationId, "interview");
      await to(applicationId, "screening");
      await to(applicationId, "interview", false);
      await due(applicationId);
      await processEmailOutbox({ workspaceId: fx.workspaceId, ids: (await rowsOf(applicationId)).map((row) => row.id) });
      expect(await statuses(applicationId)).toEqual(["cancelled"]);
      expect(provider.send).not.toHaveBeenCalled();
    });

    it("queues a cancelled email again when a person asks for it", async () => {
      const { applicationId } = await add();
      await to(applicationId, "interview");
      await cancel(applicationId);
      const result = await emailCandidateStageUpdate({
        workspaceId: fx.workspaceId,
        applicationId,
        stageId: fx.stages.interview!.id,
      });
      expect(result.success).toBe(true);
      expect(await statuses(applicationId)).toEqual(["pending"]);
    });

    it("cancels once, and says so again when asked twice", async () => {
      const { applicationId } = await add();
      await to(applicationId, "interview");
      const [row] = await rowsOf(applicationId);
      expect(await cancel(applicationId)).toEqual({ cancelled: true });
      expect(await cancel(applicationId)).toEqual({ cancelled: true });
      expect(
        await cancelScheduledStageEmail({
          workspaceId: fx.workspaceId,
          actor: allowAllActor(fx.userId),
          target: { outboxId: row!.id },
        }),
      ).toEqual({ cancelled: true });
      expect(await statuses(applicationId)).toEqual(["cancelled"]);
    });

    it("cancels nothing for an actor without the permission or from another workspace", async () => {
      const { applicationId } = await add();
      await to(applicationId, "interview");
      const [row] = await rowsOf(applicationId);
      const authorize = vi.fn(async () => {
        throw new TransitionError("permissionDenied");
      });
      for (const target of [{ applicationId }, { outboxId: row!.id }]) {
        await expect(
          cancelScheduledStageEmail({
            workspaceId: fx.workspaceId,
            actor: { userId: fx.userId, authorize },
            target,
          }),
        ).rejects.toMatchObject({ code: "permissionDenied" });
      }
      expect(authorize).toHaveBeenCalledWith({ permission: "candidates:move", kind: "move", applicationId });

      const other = await createPipelineFixture();
      try {
        expect(await cancel(applicationId, other.workspaceId)).toEqual({ cancelled: false, reason: "notFound" });
        expect(
          await cancelScheduledStageEmail({
            workspaceId: other.workspaceId,
            actor: allowAllActor(other.userId),
            target: { outboxId: row!.id },
          }),
        ).toEqual({ cancelled: false, reason: "notFound" });
      } finally {
        await other.cleanup();
      }
      expect(await statuses(applicationId)).toEqual(["pending"]);
    });

    it("never both sends and cancels when a worker races the cancel", async () => {
      const seen = new Set<string>();
      for (let round = 0; round < 12; round += 1) {
        const { applicationId } = await add();
        await to(applicationId, "interview");
        await due(applicationId);
        const [row] = await rowsOf(applicationId);
        provider.send.mockClear();
        const claim = () => processEmailOutbox({ workspaceId: fx.workspaceId, ids: [row!.id] });
        const stop = () => cancel(applicationId);
        const [first, second] = round % 2 ? [claim(), stop()] : [stop(), claim()];
        await Promise.all([first, second]);
        const result = await (round % 2 ? second : first);
        const [status] = await statuses(applicationId);
        const sent = provider.send.mock.calls.length;
        expect([status, sent, result]).toEqual(
          status === "sent"
            ? ["sent", 1, { cancelled: false, reason: "tooLate" }]
            : ["cancelled", 0, { cancelled: true }],
        );
        seen.add(status!);
      }
      expect(seen.size).toBeGreaterThan(0);
    });
  });
});

describe.skipIf(!runPipelineIntegration)("rules at volume and held rejections (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  it("asks the same number of queries for a hundred stored-rule moves as for one", async () => {
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, stageEmailPolicy: "automatic" });
    const added: Awaited<ReturnType<PipelineFixture["addApplication"]>>[] = [];
    for (let i = 0; i < 100; i += 1) {
      added.push(await fx.addApplication({ stageId: fx.stages.screening!.id }));
    }
    let queries = 0;
    const counting = new Proxy(db, {
      get(target, property) {
        const value = Reflect.get(target, property, target) as unknown;
        if (typeof value !== "function") return value;
        if (property === "select" || property === "selectDistinct") queries += 1;
        return value.bind(target);
      },
    });
    const count = async (size: number) => {
      queries = 0;
      const results = await decideMany(
        added.slice(0, size).map(({ applicationId }) => ({
          workspaceId: fx.workspaceId,
          actorUserId: null,
          surface: "api" as const,
          event: {
            kind: "stage_move" as const,
            applicationId,
            fromStageId: fx.stages.screening!.id,
            toStageId: fx.stages.interview!.id,
          },
        })),
        counting,
        { team: false },
      );
      expect(results.every((result) => result.candidate?.send && result.team.length === 0)).toBe(true);
      return queries;
    };
    const one = await count(1);
    expect(one).toBeGreaterThan(0);
    expect(await count(100)).toBe(one);
  });

  it("tells a workflow nothing once a held rejection email was cancelled", async () => {
    const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.screening!.id });
    const noticeAt = new Date(Date.now() - 3_600_000);
    const emailEventId = randomUUID();
    await db.update(applications).set({ status: "rejected" }).where(eq(applications.id, applicationId));
    await db.insert(activityEvents).values({
      workspaceId: fx.workspaceId,
      entityType: "application",
      entityId: applicationId,
      type: "application.rejected",
      metadata: {
        candidateNoticeAt: noticeAt.toISOString(),
        emailEventId,
        previousUpdatedAt: new Date().toISOString(),
      },
    });
    const ask = async () =>
      (
        await decide({
          workspaceId: fx.workspaceId,
          actorUserId: null,
          surface: "automation",
          event: {
            kind: "candidate_message",
            applicationId,
            candidateId,
            purpose: "automation",
            transactional: false,
          },
        })
      ).candidate;
    const email = async (status: "failed" | "cancelled", updatedAt: Date) => {
      await db.delete(emailOutbox).where(eq(emailOutbox.dedupeKey, `pipeline:${emailEventId}`));
      await db.insert(emailOutbox).values({
        workspaceId: fx.workspaceId,
        kind: "pipeline.rejected",
        payload: { applicationId },
        dedupeKey: `pipeline:${emailEventId}`,
        status,
        updatedAt,
      });
    };

    // A delivery that failed counts as told once its time has come.
    await email("failed", new Date());
    expect(await ask()).toMatchObject({ send: true, sendAt: null });
    // Cancelled after it was due: the candidate had already seen it.
    await email("cancelled", new Date());
    expect(await ask()).toMatchObject({ send: true });
    // Cancelled before it was due: never told, however long ago that was.
    await email("cancelled", new Date(noticeAt.getTime() - 3_600_000));
    expect(await ask()).toMatchObject({ send: false, reason: "rejection_not_told" });
  });
});
