import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import {
  activityEvents,
  applications,
  candidatePortalNotifications,
  candidates,
  db,
  domainEventOutbox,
  emailOutbox,
  jobs,
  offers,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

import type { ApplicationHook } from "./hooks/types";

const registry = vi.hoisted(() => ({ applicationHooks: [] as ApplicationHook[] }));
vi.mock("./hooks/registry", () => registry);
const mail = vi.hoisted(() => ({
  sendPipelineEmails: vi.fn<
    (workspaceId: string, emails: unknown[]) => Promise<{ queued: number; sent: number; failed: number }>
  >(async () => ({ queued: 0, sent: 0, failed: 0 })),
}));
vi.mock("@/features/pipeline/emails", () => mail);
vi.mock("@/server/webhooks/emit", () => ({
  webhookOptionsAfterPersist: (persisted: { eventId: string }) => ({
    skipDomainEvent: true,
    eventId: persisted.eventId,
  }),
  emitWebhookEvent: vi.fn(async () => undefined),
}));
vi.mock("@/features/applications/notifications", () => ({
  sendApplicationReceivedEmails: vi.fn(async () => undefined),
}));
vi.mock("@/features/applications/intake-jobs", () => ({
  runApplicationIntakeJobs: vi.fn(async () => undefined),
}));

import { asCandidateSees, portalNotificationIsVisible } from "@/features/portal/rejection-visibility";

import {
  createApplication,
  findLiveApplicationId,
  lockNextPipelineOrder,
  resolveApplicationCandidate,
} from "./create-application";
import {
  ExpectedStateConflictError,
  TransitionError,
  transitionApplications,
} from "./transitions";

const HOUR = 3_600_000;

describe.skipIf(!runPipelineIntegration)("hiring core extension points (database)", () => {
  let fx: PipelineFixture;
  let calls: string[];

  beforeAll(async () => {
    fx = await createPipelineFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(() => {
    calls = [];
    registry.applicationHooks.length = 0;
    mail.sendPipelineEmails.mockClear();
  });

  const reject = { kind: "reject", rejection: { reasonCode: "other", sendEmail: true } } as const;
  const run = (
    applicationIds: string[],
    options: Partial<Parameters<typeof transitionApplications>[0]> &
      Pick<Parameters<typeof transitionApplications>[0], "transition">,
  ) =>
    transitionApplications({
      workspaceId: fx.workspaceId,
      actor: allowAllActor(fx.userId),
      applicationIds,
      ...options,
    });
  const add = () => fx.addApplication({ stageId: fx.stages.screening!.id });
  const row = async (id: string) =>
    (await db.select().from(applications).where(eq(applications.id, id)))[0]!;
  const sentEmails = () =>
    mail.sendPipelineEmails.mock.calls.flatMap((call) => call[1] as Array<{ sendAt?: Date }>);

  /** A hook that records its calls and can be told to fail. */
  function hook(name: string, fail: Partial<Record<"inTransaction" | "afterCommit", boolean>> = {}): ApplicationHook {
    const phases = (event: string) => ({
      inTransaction: async (_tx: unknown, context: { application: { id: string } }) => {
        calls.push(`${name}:${event}:tx:${context.application.id}`);
        if (fail.inTransaction) throw new Error(`${name} failed`);
      },
      afterCommit: async (context: { application: { id: string } }) => {
        calls.push(`${name}:${event}:after:${context.application.id}`);
        if (fail.afterCommit) throw new Error(`${name} failed`);
      },
    });
    return { name, created: phases("created"), transitioned: phases("transitioned") };
  }

  async function openJob() {
    const { jobId } = await fx.addJob();
    await db
      .update(jobs)
      .set({ applicationConfig: { resumeRequired: false, questions: [] } })
      .where(eq(jobs.id, jobId));
    return jobId;
  }
  const profile = (email: string) =>
    ({ firstName: "Ada", lastName: "Lovelace", email, educationEntries: [], experienceEntries: [], questionAnswers: {} }) as never;
  const apply = (jobId: string, email: string) =>
    createApplication({
      workspaceId: fx.workspaceId,
      jobId,
      channel: "api",
      candidate: { kind: "profile", values: profile(email) },
      actorUserId: fx.userId,
    });

  describe("hooks", () => {
    it("run in registry order, in the transaction and then after commit", async () => {
      registry.applicationHooks.push(hook("a"), hook("b"));
      const jobId = await openJob();
      const created = await apply(jobId, `order-${randomUUID()}@example.test`);
      if (!created.ok) throw new Error(created.code);
      const id = created.application.id;
      expect(calls).toEqual([
        `a:created:tx:${id}`,
        `b:created:tx:${id}`,
        `a:created:after:${id}`,
        `b:created:after:${id}`,
      ]);

      calls = [];
      const { applicationId } = await add();
      await run([applicationId], { transition: reject });
      expect(calls).toEqual([
        `a:transitioned:tx:${applicationId}`,
        `b:transitioned:tx:${applicationId}`,
        `a:transitioned:after:${applicationId}`,
        `b:transitioned:after:${applicationId}`,
      ]);
    });

    it("abort the whole change when a transaction phase fails", async () => {
      registry.applicationHooks.push(hook("a", { inTransaction: true }), hook("b"));
      const jobId = await openJob();
      const email = `abort-${randomUUID()}@example.test`;
      await expect(apply(jobId, email)).rejects.toThrow("a failed");
      expect(await db.select().from(candidates).where(eq(candidates.email, email))).toEqual([]);

      const { applicationId } = await add();
      await expect(run([applicationId], { transition: reject })).rejects.toThrow("a failed");
      expect((await row(applicationId)).status).toBe("active");
      expect(
        await db.select().from(domainEventOutbox).where(eq(domainEventOutbox.aggregateId, applicationId)),
      ).toEqual([]);
      expect(mail.sendPipelineEmails).not.toHaveBeenCalled();
      expect(calls.some((call) => call.includes(":after:"))).toBe(false);
    });

    it("isolate an after-commit failure from the other hooks and the change", async () => {
      registry.applicationHooks.push(hook("a", { afterCommit: true }), hook("b"));
      const jobId = await openJob();
      const created = await apply(jobId, `isolated-${randomUUID()}@example.test`);
      expect(created.ok).toBe(true);
      const { applicationId } = await add();
      await expect(run([applicationId], { transition: reject })).resolves.toBeDefined();
      expect((await row(applicationId)).status).toBe("rejected");
      expect(calls.filter((call) => call.startsWith("b:") && call.includes(":after:"))).toHaveLength(2);
    });

    it("see a hire before the sibling it withdraws, and nothing for a no-op", async () => {
      const contexts: Array<Record<string, unknown>> = [];
      registry.applicationHooks.push({
        name: "context",
        transitioned: {
          afterCommit: async (context) => {
            contexts.push(context);
          },
        },
      });
      const other = await fx.addJob();
      const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.offer!.id });
      await fx.addAcceptedOffer(applicationId);
      const [sibling] = await db
        .insert(applications)
        .values({ workspaceId: fx.workspaceId, candidateId, jobId: other.jobId, currentStageId: other.stages.interview!.id })
        .returning({ id: applications.id });

      await run([applicationId], {
        transition: { kind: "hire" },
        source: { surface: "dashboard", bulkOperationId: "op-1" },
      });
      expect(contexts).toEqual([
        expect.objectContaining({
          status: "hired",
          previousStatus: "active",
          actorUserId: fx.userId,
          sibling: null,
          source: { surface: "dashboard", bulkOperationId: "op-1" },
        }),
        expect.objectContaining({
          status: "withdrawn",
          actorUserId: null,
          sibling: { hiredApplicationId: applicationId, hiredJobId: fx.jobId },
          application: expect.objectContaining({ id: sibling!.id }),
        }),
      ]);

      contexts.length = 0;
      await run([applicationId], { transition: { kind: "hire" } });
      expect(contexts).toEqual([]);
    });
  });

  describe("expected state", () => {
    it("applies when it still holds and refuses with the current state when not", async () => {
      const { applicationId } = await add();
      const expected = { stageId: fx.stages.screening!.id, status: "active" as const };
      await run([applicationId], {
        transition: { kind: "move", toStageId: fx.stages.interview!.id },
        expected,
      });
      mail.sendPipelineEmails.mockClear();

      const error = await run([applicationId], { transition: reject, expected }).catch((e) => e);
      expect(error).toBeInstanceOf(ExpectedStateConflictError);
      expect((error as ExpectedStateConflictError).current).toEqual([
        { applicationId, stageId: fx.stages.interview!.id, status: "active" },
      ]);
      expect((await row(applicationId)).status).toBe("active");
      expect(sentEmails()).toEqual([]);
    });

    it("lets only one of two concurrent decisions through", async () => {
      const { applicationId } = await add();
      const expected = { stageId: fx.stages.screening!.id, status: "active" as const };
      const results = await Promise.allSettled([
        run([applicationId], { transition: reject, expected }),
        run([applicationId], {
          transition: { kind: "move", toStageId: fx.stages.interview!.id },
          expected,
        }),
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(
        (results.find((result) => result.status === "rejected") as PromiseRejectedResult).reason,
      ).toBeInstanceOf(ExpectedStateConflictError);
    });
  });

  describe("held rejection", () => {
    const sendAtOf = () => sentEmails()[0]!.sendAt!.getTime();

    it("hides the rejection from every candidate surface until it is due", async () => {
      const { applicationId, candidateId } = await add();
      const before = Date.now();
      await run([applicationId], { transition: reject, holdSeconds: 600 });

      expect(sendAtOf()).toBeGreaterThanOrEqual(before + 600_000);
      expect(sendAtOf()).toBeLessThanOrEqual(Date.now() + 600_000);
      const [seen] = await asCandidateSees(fx.workspaceId, [await row(applicationId)]);
      expect(seen).toMatchObject({ status: "active", currentStageId: fx.stages.screening!.id });
      const visible = await db
        .select()
        .from(candidatePortalNotifications)
        .where(
          and(eq(candidatePortalNotifications.candidateId, candidateId), portalNotificationIsVisible()),
        );
      expect(visible).toEqual([]);
      const [activity] = await db
        .select()
        .from(activityEvents)
        .where(and(eq(activityEvents.entityId, applicationId), eq(activityEvents.type, "application.rejected")));
      expect(activity!.metadata).toMatchObject({
        candidateNoticeAt: new Date(sendAtOf()).toISOString(),
      });
      expect(await db.select().from(emailOutbox).where(eq(emailOutbox.workspaceId, fx.workspaceId))).toEqual([]);
    });

    it("caps at 24 hours and keeps a longer chosen delay", async () => {
      const capped = await add();
      const before = Date.now();
      await run([capped.applicationId], { transition: reject, holdSeconds: 10 * 24 * 3600 });
      expect(sendAtOf()).toBeGreaterThanOrEqual(before + 24 * HOUR);
      expect(sendAtOf()).toBeLessThanOrEqual(Date.now() + 24 * HOUR);

      mail.sendPipelineEmails.mockClear();
      const delayed = await add();
      await run([delayed.applicationId], {
        transition: { kind: "reject", rejection: { reasonCode: "other", sendEmail: true, emailDelayHours: 72 } },
        holdSeconds: 600,
      });
      expect(sendAtOf()).toBeGreaterThanOrEqual(before + 72 * HOUR);
    });

    it("is refused with a sent offer, changing nothing", async () => {
      const { applicationId, candidateId } = await add();
      await db.insert(offers).values({
        workspaceId: fx.workspaceId,
        applicationId,
        candidateId,
        jobId: fx.jobId,
        status: "sent",
        title: "Sent",
        createdById: fx.userId,
      });
      await expect(run([applicationId], { transition: reject, holdSeconds: 600 })).rejects.toMatchObject({
        code: "delayWithSentOffer",
      });
      expect((await row(applicationId)).status).toBe("active");
    });

    it("holds nothing at zero or without an email, and refuses a value that is no number", async () => {
      const zero = await add();
      await run([zero.applicationId], { transition: reject, holdSeconds: 0 });
      expect(sentEmails()[0]!.sendAt).toBeUndefined();

      const silent = await add();
      await run([silent.applicationId], {
        transition: { kind: "reject", rejection: { reasonCode: "other", sendEmail: false } },
        holdSeconds: 600,
      });
      const [seen] = await asCandidateSees(fx.workspaceId, [await row(silent.applicationId)]);
      expect(seen!.status).toBe("rejected");

      const broken = await add();
      await expect(
        run([broken.applicationId], { transition: reject, holdSeconds: Number.NaN }),
      ).rejects.toBeInstanceOf(TransitionError);
      expect((await row(broken.applicationId)).status).toBe("active");
    });
  });

  describe("in-transaction callback", () => {
    it("sees every item and rolls the transition back when it fails", async () => {
      const first = await add();
      const second = await fx.addApplication({ stageId: fx.stages.interview!.id });
      const ids = [first.applicationId, second.applicationId];
      const move = { kind: "move", toStageId: fx.stages.interview!.id } as const;

      await expect(
        run(ids, {
          transition: move,
          inTransaction: async () => {
            throw new Error("status not stored");
          },
        }),
      ).rejects.toThrow("status not stored");
      expect((await row(first.applicationId)).currentStageId).toBe(fx.stages.screening!.id);

      const seen: Array<[string, boolean]> = [];
      await run(ids, {
        transition: move,
        inTransaction: async (tx, applied) => {
          // Reads its own uncommitted change: it shares the transaction.
          const [current] = await tx.select().from(applications).where(eq(applications.id, first.applicationId));
          expect(current!.currentStageId).toBe(fx.stages.interview!.id);
          seen.push(...applied.map((item) => [item.application.id, item.changed] as [string, boolean]));
        },
      });
      expect(new Map(seen)).toEqual(
        new Map([
          [first.applicationId, true],
          [second.applicationId, false],
        ]),
      );
    });
  });

  describe("creation internals", () => {
    it("lets another writer resolve the candidate, find a live application and take a position", async () => {
      const jobId = await openJob();
      const email = `internal-${randomUUID()}@example.test`;
      const created = await apply(jobId, email);
      if (!created.ok) throw new Error(created.code);
      const { application, candidate } = created;

      await db.transaction(async (tx) => {
        const lookup = { workspaceId: fx.workspaceId, candidateId: candidate.id, jobId };
        expect(await findLiveApplicationId(tx, lookup)).toBe(application.id);
        expect(await findLiveApplicationId(tx, { ...lookup, workspaceId: "elsewhere" })).toBeNull();
        expect(await lockNextPipelineOrder(tx, fx.workspaceId, application.currentStageId)).toBe(2);
        const input = {
          workspaceId: fx.workspaceId,
          candidate: { kind: "profile" as const, values: profile(email.toUpperCase()) },
          trashedProfile: "refuse" as const,
        };
        await expect(resolveApplicationCandidate(tx, { ...input, jobId })).resolves.toEqual({
          ok: false,
          code: "alreadyApplied",
        });
        await expect(
          resolveApplicationCandidate(tx, { ...input, jobId: fx.jobId }),
        ).resolves.toMatchObject({ ok: true, candidate: { id: candidate.id } });
        await expect(
          resolveApplicationCandidate(tx, {
            ...input,
            workspaceId: "elsewhere",
            jobId,
            candidate: { kind: "existing", candidateId: candidate.id },
          }),
        ).resolves.toEqual({ ok: false, code: "candidateNotFound" });
      });
    });
  });
});
