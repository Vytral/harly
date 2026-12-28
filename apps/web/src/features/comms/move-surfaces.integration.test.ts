/**
 * What each way a person moves a candidate sends, by rule. The first block, a
 * workspace with no rule, was written against the code before the surfaces were
 * aligned.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";

import {
  activityEvents,
  applications,
  candidatePortalNotifications,
  candidates,
  db,
  emailOutbox,
  emailSuppressions,
  jobHiringTeam,
  jobs,
  jobStages,
  member,
  notifications,
  user,
  workspaceSettings,
} from "@harly/db";

import type { Permission } from "@/features/workspaces/permissions";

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
const reads = vi.hoisted(() => ({ count: 0 }));

vi.mock("@harly/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@harly/db")>();
  // Counts queries for the bulk preview.
  const db = new Proxy(actual.db, {
    get(target, property) {
      const value = Reflect.get(target, property) as unknown;
      if (typeof value !== "function") return value;
      if (property === "select") reads.count++;
      return value.bind(target);
    },
  });
  return { ...actual, db };
});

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

import { bulkMoveApplications, moveApplicationStage } from "@/features/pipeline/actions";
import { rejectApplicationForApi } from "@/features/applications/service";
import { loadReviewCard } from "@/features/review-session/card";
import { decideReview, undoReview } from "@/features/review-session/decide";
import { moveEmailChoice } from "@/features/review-session/session-state";
import { PERMISSIONS, unrestrictedRoleScope } from "@/features/workspaces/permissions";
import { cancelMoveEmails } from "@/features/pipeline/stage-notify";
import { processEmailOutbox } from "@/lib/email/outbox-processor";
import { notifyInboxEvent } from "@/server/notify/inbox";

import { MAX_BULK_APPLICATIONS } from "@/features/pipeline/bulk-limits";

import { previewMove } from "./move-preview";
import { notifyChoice } from "./move-report";

describe.skipIf(!runPipelineIntegration)("human moves by surface (database)", () => {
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
    await setRule(null);
  });

  async function setRule(policy: "never" | "ask" | "automatic" | null) {
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, stageEmailPolicy: policy })
      .onConflictDoUpdate({
        target: workspaceSettings.organizationId,
        set: { stageEmailPolicy: policy },
      });
  }

  const add = () => fx.addApplication({ stageId: fx.stages.screening!.id });
  const actor = (over: { permissions?: readonly Permission[]; assignedOnly?: boolean; userId?: string } = {}) => ({
    workspaceId: fx.workspaceId,
    userId: over.userId ?? fx.userId,
    permissions: over.permissions ?? PERMISSIONS,
    scope: over.assignedOnly
      ? { jobAccess: "assigned" as const, departments: [], regions: [] }
      : unrestrictedRoleScope(),
  });
  const preview = async (
    applicationIds: string[],
    over: Partial<Parameters<typeof previewMove>[0]> = {},
  ) =>
    previewMove({
      actor: actor(),
      applicationIds,
      toStageId: fx.stages.interview!.id,
      ...over,
    });
  const emailsOf = (applicationId: string) =>
    db
      .select()
      .from(emailOutbox)
      .where(
        and(
          eq(emailOutbox.workspaceId, fx.workspaceId),
          sql`${emailOutbox.payload}->>'applicationId' = ${applicationId}`,
        ),
      );
  const move = (applicationId: string, notifyCandidate?: boolean) =>
    moveApplicationStage({
      workspaceId: fx.workspaceId,
      applicationId,
      fromStageId: null,
      toStageId: fx.stages.interview!.id,
      ...(notifyCandidate === undefined ? {} : { notifyCandidate }),
    });

  describe("with no rule", () => {
    it.each([
      ["a board drag", undefined, 0],
      ["a confirmation left unticked", false, 0],
      ["a confirmation ticked", true, 1],
    ] as const)("%s", async (_name, choice, sent) => {
      const { applicationId } = await add();
      expect((await move(applicationId, choice)).success).toBe(true);
      const rows = await emailsOf(applicationId);
      expect(rows).toHaveLength(sent);
      if (sent) expect(rows[0]!.sendAt).toBeNull();
    });

    it.each([
      ["left unticked", false, 0],
      ["ticked", true, 1],
    ] as const)("a bulk confirmation %s", async (_name, choice, sent) => {
      const added = [await add(), await add()];
      const result = await bulkMoveApplications({
        workspaceId: fx.workspaceId,
        applicationIds: added.map((item) => item.applicationId),
        toStageId: fx.stages.interview!.id,
        notifyCandidate: choice,
      });
      expect(result.success).toBe(true);
      for (const item of added) expect(await emailsOf(item.applicationId)).toHaveLength(sent);
    });
  });

  /** What the confirmation sends when the box is left as it opened. */
  const untouched = async (ids: string[]) => notifyChoice((await preview(ids))!, null);
  const advance = async (applicationId: string) => {
    const card = (await loadReviewCard(actor(), applicationId))!;
    const toStageId = card.nextStage!.id;
    const result = await decideReview({
      actor: actor(),
      transitionActor: allowAllActor(fx.userId),
      applicationId,
      expected: { stageId: card.stage.id, status: card.status },
      decision: {
        kind: "move",
        toStageId,
        notifyCandidate: moveEmailChoice(null, card.moveEmail[toStageId]),
      },
    });
    expect(result.ok).toBe(true);
    return result;
  };

  type Sent = "nothing" | "at once" | "after the wait";
  const sentFor = async (applicationId: string): Promise<Sent> => {
    const rows = await emailsOf(applicationId);
    if (rows.length === 0) return "nothing";
    expect(rows).toHaveLength(1);
    return rows[0]!.sendAt ? "after the wait" : "at once";
  };

  const SURFACES = {
    "board drag": async (ids: string[]) => void (await move(ids[0]!)),
    "candidate page or list, untouched": async (ids: string[]) =>
      void (await move(ids[0]!, await untouched(ids))),
    "bulk confirmation, untouched": async (ids: string[]) =>
      void (await bulkMoveApplications({
        workspaceId: fx.workspaceId,
        applicationIds: ids,
        toStageId: fx.stages.interview!.id,
        notifyCandidate: await untouched(ids),
      })),
    "review session, untouched": async (ids: string[]) => void (await advance(ids[0]!)),
  };

  const RULES: [string, "never" | "ask" | "automatic" | null, Sent][] = [
    ["no rule", null, "nothing"],
    ["ask", "ask", "nothing"],
    ["automatic", "automatic", "after the wait"],
    ["never", "never", "nothing"],
  ];

  describe("the same rule gives every surface the same answer", () => {
    it.each(
      Object.keys(SURFACES).flatMap((surface) =>
        RULES.map(([name, rule, sent]) => [surface, name, rule, sent] as const),
      ),
    )("%s under %s", async (surface, _name, rule, sent) => {
      await setRule(rule);
      const ids = [(await add()).applicationId];
      if (surface.startsWith("bulk")) ids.push((await add()).applicationId);
      await SURFACES[surface as keyof typeof SURFACES](ids);
      for (const id of ids) expect(await sentFor(id)).toBe(sent);
    });

    it("lets a review session undo an automatic move while its email waits", async () => {
      await setRule("automatic");
      const { applicationId } = await add();
      const result = await advance(applicationId);
      if (!result.ok) throw new Error("not decided");
      expect(result.sendAt).not.toBeNull();
      expect(
        await undoReview({
          actor: actor(),
          transitionActor: allowAllActor(fx.userId),
          applicationId,
          token: result.undo,
        }),
      ).toMatchObject({ ok: true });
      expect((await emailsOf(applicationId)).map((row) => row.status)).toEqual(["cancelled"]);
      expect(await stageOf(applicationId)).toBe(fx.stages.screening!.id);
    });

    it.each([
      ["ask", 0, 1, 0],
      ["automatic", 1, 1, 2],
      ["never", 0, 0, 0],
    ] as const)("previews %s", async (rule, told, toldIfAsked, minutes) => {
      await setRule(rule);
      const { applicationId } = await add();
      expect(await preview([applicationId])).toMatchObject({
        mode: rule,
        told,
        toldIfAsked,
        minutes,
        ruleHref: rule === "never" ? "/settings/email" : null,
      });
    });

    it("does not send more than the rule allows from a stale dialog", async () => {
      // Opened ticked, then the rule was tightened.
      for (const tighter of ["never", "ask"] as const) {
        await setRule("automatic");
        const { applicationId } = await add();
        const choice = await untouched([applicationId]);
        await setRule(tighter);
        expect((await move(applicationId, choice)).success).toBe(true);
        expect(await sentFor(applicationId)).toBe("nothing");
      }
      // Opened unticked, then the rule became automatic: the box was what they saw.
      await setRule("ask");
      const unticked = await add();
      const choice = await untouched([unticked.applicationId]);
      await setRule("automatic");
      await move(unticked.applicationId, choice);
      expect(await sentFor(unticked.applicationId)).toBe("nothing");
      // Ticked, then the rule became never: refused, and nobody moves.
      await setRule("ask");
      const ticked = await add();
      await setRule("never");
      expect(await move(ticked.applicationId, true)).toMatchObject({
        success: false,
        code: "stage_emails_disabled",
      });
      expect(await stageOf(ticked.applicationId)).toBe(fx.stages.screening!.id);
    });
  });

  const stageOf = async (applicationId: string) =>
    (
      await db
        .select({ stageId: applications.currentStageId })
        .from(applications)
        .where(eq(applications.id, applicationId))
    )[0]!.stageId;

  describe("who will be told", () => {
    const written = async () =>
      Promise.all(
        [emailOutbox, notifications, activityEvents, candidatePortalNotifications].map((table) =>
          db.$count(table, eq(table.workspaceId, fx.workspaceId)),
        ),
      );

    it("only reads, also about a rejection the candidate has not heard of", async () => {
      await setRule("automatic");
      const { applicationId } = await add();
      await rejectApplicationForApi({
        workspaceId: fx.workspaceId,
        applicationId,
        actor: allowAllActor(fx.userId),
        rejection: { sendEmail: true, emailDelayHours: 24 },
      });
      const before = await written();
      const held = await emailsOf(applicationId);
      const result = await preview([applicationId]);
      // Reopening tells nobody unless someone asks.
      expect(result).toMatchObject({ told: 0, toldIfAsked: 1 });
      expect(result!.skippedByDefault).toEqual([{ reason: "needs_choice", count: 1 }]);
      expect(await written()).toEqual(before);
      expect(await emailsOf(applicationId)).toEqual(held);
    });

    it("says why someone is not told", async () => {
      await setRule("automatic");
      const noOffer = await add();
      expect(await preview([noOffer.applicationId], { toStageId: fx.stages.offer!.id })).toMatchObject({
        told: 0,
        toldIfAsked: 1,
        skippedByDefault: [{ reason: "offer_not_sent", count: 1 }],
      });
      const blocked = await add();
      const [candidate] = await db.select().from(candidates).where(eq(candidates.id, blocked.candidateId));
      await db.insert(emailSuppressions).values({
        workspaceId: fx.workspaceId,
        email: candidate!.email,
        reason: "bounce",
      });
      expect(await preview([blocked.applicationId])).toMatchObject({
        toldIfAsked: 0,
        skippedByDefault: [{ reason: "suppressed", count: 1 }],
      });
      await db
        .update(workspaceSettings)
        .set({ portalShowApplicationStatus: false })
        .where(eq(workspaceSettings.organizationId, fx.workspaceId));
      const hidden = await add();
      expect(await preview([hidden.applicationId])).toMatchObject({
        toldIfAsked: 0,
        skippedByDefault: [{ reason: "status_hidden", count: 1 }],
      });
      const result = await move(hidden.applicationId);
      expect(result.candidateEmail).toMatchObject({
        waiting: [],
        skipped: [{ reason: "status_hidden", count: 1 }],
      });
      await db
        .update(workspaceSettings)
        .set({ portalShowApplicationStatus: true })
        .where(eq(workspaceSettings.organizationId, fx.workspaceId));
    });

    it("shows the email that delivery then sends, in the candidate's language", async () => {
      await setRule("automatic");
      const { applicationId, candidateId } = await add();
      await db.update(candidates).set({ preferredEmailLocale: "de" }).where(eq(candidates.id, candidateId));
      const shown = (await preview([applicationId]))!;
      expect(shown.sample).toMatchObject({ language: "de", templateName: null, masked: false });
      expect(shown.rows[0]!.email).toContain("@example.test");
      // A row that is told carries no reason.
      expect(shown.rows[0]).toMatchObject({ byDefault: null, ifAsked: null });
      await move(applicationId);
      await db
        .update(emailOutbox)
        .set({ sendAt: new Date(Date.now() - 1000) })
        .where(sql`${emailOutbox.payload}->>'applicationId' = ${applicationId}`);
      await processEmailOutbox({ workspaceId: fx.workspaceId });
      expect(provider.send).toHaveBeenCalledTimes(1);
      expect(provider.send.mock.calls[0]![1].subject).toBe(shown.sample!.subject);
    });

    it("names exactly the teammates the move notifies", async () => {
      const [teammate, outsider] = [`u-${randomUUID()}`, `u-${randomUUID()}`];
      await db.insert(user).values(
        [teammate, outsider].map((id, index) => ({
          id,
          name: index ? "Outsider Admin" : "Team Mate",
          email: `${id}@example.test`,
          createdAt: new Date(),
          updatedAt: new Date(),
        })),
      );
      await db.insert(member).values([
        { id: `m-${teammate}`, organizationId: fx.workspaceId, userId: teammate, role: "recruiter", createdAt: new Date() },
        { id: `m-${outsider}`, organizationId: fx.workspaceId, userId: outsider, role: "admin", createdAt: new Date() },
      ]);
      await db.insert(jobHiringTeam).values({
        workspaceId: fx.workspaceId,
        jobId: fx.jobId,
        userId: teammate,
      });
      const { applicationId, candidateId } = await add();
      const shown = (await preview([applicationId]))!;
      expect(shown.team).toEqual({ count: 2, names: ["Outsider Admin", "Team Mate"], byRule: 0 });

      await notifyInboxEvent(
        fx.workspaceId,
        "application.stage_changed",
        { applicationId, candidateId, jobId: fx.jobId },
        fx.userId,
        randomUUID(),
      );
      const told = await db
        .select({ userId: notifications.userId })
        .from(notifications)
        .where(and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.type, "application.stage_changed")));
      expect(new Set(told.map((row) => row.userId))).toEqual(new Set([teammate, outsider]));

      const without = actor({ permissions: PERMISSIONS.filter((p) => p !== "members:read") });
      expect((await preview([applicationId], { actor: without }))!.team).toEqual({ count: 2, names: null, byRule: 0 });
      await db.delete(jobHiringTeam).where(eq(jobHiringTeam.userId, teammate));
      await db.delete(user).where(inArray(user.id, [teammate, outsider]));
    });

    it("withholds what the viewer may not see", async () => {
      const { applicationId } = await add();
      expect(
        await preview([applicationId], {
          actor: actor({ permissions: PERMISSIONS.filter((p) => p !== "candidates:move") }),
        }),
      ).toBeNull();
      // A restricted member of another job sees nothing of this one.
      expect(await preview([applicationId], { actor: actor({ assignedOnly: true }) })).toBeNull();
      const blind = actor({ permissions: PERMISSIONS.filter((p) => p !== "candidates:view") });
      expect(await preview([applicationId], { actor: blind })).toMatchObject({
        rows: [{ name: null, email: null }],
        sample: null,
      });
      const foreign = await createPipelineFixture();
      const theirs = await foreign.addApplication({ stageId: foreign.stages.screening!.id });
      const otherJob = await fx.addJob();
      const elsewhere = await fx.addApplication({
        jobId: otherJob.jobId,
        stageId: otherJob.stages.screening!.id,
      });
      const mixed = await preview([theirs.applicationId, elsewhere.applicationId, applicationId]);
      expect(mixed!.blocked).toBe(2);
      expect(mixed!.rows.map((row) => [row.blocked, row.name !== null])).toEqual([
        ["no_access", false],
        ["other_job", true],
        [null, true],
      ]);
      expect(
        await preview([applicationId], { toStageId: foreign.stages.interview!.id }),
      ).toBeNull();
      await foreign.cleanup();

      await db
        .update(workspaceSettings)
        .set({ aiResumeAnonymization: true })
        .where(eq(workspaceSettings.organizationId, fx.workspaceId));
      await setRule("automatic");
      const masked = (await preview([applicationId]))!;
      expect(masked.rows[0]!.email).toBeNull();
      expect(masked.sample!.masked).toBe(true);
      expect(masked.sample!.html).not.toContain("Fixture,");
      await db
        .update(workspaceSettings)
        .set({ aiResumeAnonymization: false })
        .where(eq(workspaceSettings.organizationId, fx.workspaceId));
    });

    it("pages the largest bulk move with the queries of two", async () => {
      await setRule("automatic");
      const job = await fx.addJob();
      const ids: string[] = [];
      for (let index = 0; index < MAX_BULK_APPLICATIONS; index++) {
        ids.push(
          (await fx.addApplication({ jobId: job.jobId, stageId: job.stages.screening!.id }))
            .applicationId,
        );
      }
      const count = async (size: number, page = 0) => {
        reads.count = 0;
        const result = await preview(ids.slice(0, size), { toStageId: job.stages.interview!.id, page });
        return { result: result!, queries: reads.count };
      };
      const two = await count(2);
      const all = await count(MAX_BULK_APPLICATIONS, 9);
      expect(two.queries).toBeGreaterThan(5);
      expect(all.queries).toBe(two.queries);
      expect(all.result).toMatchObject({ total: 100, told: 100, pages: 10, page: 9 });
      expect(all.result.rows).toHaveLength(10);
      // One more than a move takes is not previewed at all.
      expect(await preview([...ids, randomUUID()], { toStageId: job.stages.interview!.id })).toBeNull();
    }, 60_000);
  });

  describe("Don't send", () => {
    const waiting = async (ids: string[]) => {
      await setRule("automatic");
      const result = await bulkMoveApplications({
        workspaceId: fx.workspaceId,
        applicationIds: ids,
        toStageId: fx.stages.interview!.id,
      });
      expect(result.candidateEmail).toMatchObject({ mode: "automatic", minutes: 2, sending: 0 });
      expect(result.candidateEmail!.waiting).toHaveLength(ids.length);
      return result.candidateEmail!.waiting;
    };
    const statuses = async (ids: string[]) =>
      Promise.all(ids.map(async (id) => (await emailsOf(id))[0]!.status));

    it("stops every waiting email of the move, once or twice", async () => {
      const ids = [(await add()).applicationId, (await add()).applicationId];
      const eventIds = await waiting(ids);
      for (let click = 0; click < 2; click++) {
        expect(await cancelMoveEmails({ actor: actor(), eventIds })).toEqual({ cancelled: 2, tooLate: 0 });
      }
      expect(await statuses(ids)).toEqual(["cancelled", "cancelled"]);
    });

    it("counts what a worker already took as too late", async () => {
      const ids = [(await add()).applicationId, (await add()).applicationId];
      const eventIds = await waiting(ids);
      await db
        .update(emailOutbox)
        .set({ status: "processing" })
        .where(eq(emailOutbox.dedupeKey, `pipeline:${eventIds[0]}`));
      expect(await cancelMoveEmails({ actor: actor(), eventIds })).toEqual({ cancelled: 1, tooLate: 1 });
    });

    it("refuses without the permission, out of scope or from another workspace", async () => {
      const ids = [(await add()).applicationId];
      const eventIds = await waiting(ids);
      const reader = actor({ permissions: ["candidates:view"] });
      expect(await cancelMoveEmails({ actor: reader, eventIds })).toBe("denied");
      expect(await cancelMoveEmails({ actor: actor({ assignedOnly: true }), eventIds })).toBe("denied");
      expect(
        await cancelMoveEmails({ actor: { ...actor(), workspaceId: "another" }, eventIds }),
      ).toBe("notFound");
      expect(await statuses(ids)).toEqual(["pending"]);
    });
  });

  it("links the job's pipeline when the job holds the never rule", async () => {
    const job = await fx.addJob();
    await db.update(jobs).set({ stageEmailMode: "never" }).where(eq(jobs.id, job.jobId));
    const { applicationId } = await fx.addApplication({
      jobId: job.jobId,
      stageId: job.stages.screening!.id,
    });
    const to = { toStageId: job.stages.interview!.id };
    expect((await preview([applicationId], to))!.ruleHref).toBe(`/dashboard/pipeline?jobId=${job.jobId}`);
    const noEdit = actor({ permissions: PERMISSIONS.filter((p) => p !== "jobs:edit") });
    expect((await preview([applicationId], { ...to, actor: noEdit }))!.ruleHref).toBeNull();
    // A stage cannot loosen a job that never sends.
    await db.update(jobStages).set({ emailMode: "ask" }).where(eq(jobStages.id, job.stages.interview!.id));
    expect((await preview([applicationId], to))!.mode).toBe("never");
  });
});
