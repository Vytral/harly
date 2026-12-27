import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";

import {
  applicationStageHistory,
  applications,
  candidates,
  createDatabaseClient,
  customRoles,
  db,
  interviewFeedbackRequests,
  interviews,
  jobApprovalRequests,
  jobHiringTeam,
  mailMessages,
  mailThreads,
  notificationPreferences,
  offerApprovals,
  offers,
  scorecards,
  tasks,
  workspaceSettings,
} from "@harly/db";

import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));

vi.mock("server-only", () => ({}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: ctx.workspaceId, name: "Work", slug: "work" },
    user: { id: ctx.userId, email: "work@example.test", name: "Work User", image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  })),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));
vi.mock("@/i18n/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}));

import { listFeedback } from "@/features/feedback/data";
import { parseCandidateFilter } from "@/features/filters/candidate-filter";
import { listCandidatePage } from "@/features/filters/candidate-page";
import { listMyInterviewsToday } from "@/features/interviews/my-today";
import { listJobsToApprove } from "@/features/jobs/approval-queue";
import { getInboxData } from "@/features/mailbox/data";
import { listOffersInbox } from "@/features/offers/inbox";
import { localDateKey } from "@/features/reports/window";
import { getReviewQueue } from "@/features/review/queue";
import { indexMyScorecards, isPendingMyReview, type ReviewStageRow } from "@/features/review/rules";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { listTaskGroups } from "@/features/tasks/paged";
import { parseTaskFilters } from "@/features/tasks/url-filters";

import { getWork, type Work, type WorkKind } from "./counts";
import { personTimeZone } from "./time-zone";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ZONE = "Europe/Madrid";
// Local noon, far from midnight, so the seeded "today" never slips.
const NOW = new Date();
NOW.setUTCHours(11, 0, 0, 0);

describe.skipIf(!runPipelineIntegration)("my work (database)", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  let jobB: string;
  let stagesB: PipelineFixture["stages"];
  let me: string;
  let scoped: string;
  let colleague: string;
  const users: string[] = [];
  const scopedRole = `scoped-${randomUUID().slice(0, 8)}`;

  async function actorOf(userId: string, roleKey: string, workspaceId = fx.workspaceId) {
    ctx.workspaceId = workspaceId;
    ctx.userId = userId;
    ctx.roleKey = roleKey;
    return resolveSearchActor();
  }
  const owner = () => actorOf(me, "owner");
  const restricted = () => actorOf(scoped, scopedRole);

  const count = (work: Work, kind: WorkKind) => work.rows.find((row) => row.kind === kind)?.count ?? 0;
  const params = (href: string) => new URLSearchParams(href.split("?")[1]);

  /** The rows of the page each link opens, read the way that page reads them. */
  async function destination(work: Work, kind: WorkKind): Promise<number> {
    const row = work.rows.find((item) => item.kind === kind);
    if (!row) return 0;
    const actor = await actorOf(ctx.userId, ctx.roleKey);
    const query = params(row.href);
    switch (kind) {
      case "review":
        return (await getReviewQueue(actor)).items.length;
      case "replies":
        return (await getInboxData({ filter: query.get("filter")! })).threads.length;
      case "followUps":
      case "tasks": {
        const today = localDateKey(NOW, await personTimeZone(actor.workspaceId, actor.userId));
        const groups = await listTaskGroups(parseTaskFilters(query), { layout: "list", today });
        return groups.reduce((sum, group) => sum + group.items.length, 0);
      }
      case "interviews":
        expect(query.get("tab")).toBe("today");
        return (await listMyInterviewsToday(actor, { timeZone: ZONE, now: NOW })).length;
      case "feedbackOwed":
      case "feedbackAsked": {
        const view = query.get("view") as "owed" | "asked";
        return (await listFeedback(actor, { view, overdue: false, jobId: null, reviewerId: null })).rows.length;
      }
      case "stalled":
        return (await listCandidatePage(actor, parseCandidateFilter(query), { limit: 100 })).ids.length;
      case "offerApprovals":
        expect(query.get("view")).toBe("approve");
        return (await listOffersInbox({ toApprove: true })).items.length;
      case "offerRequests":
        expect(query.get("view")).toBe("requests");
        return (await listOffersInbox({ withRequests: true })).items.length;
      case "jobApprovals":
        return (await listJobsToApprove(actor)).length;
    }
  }

  async function person(jobId: string, stageId: string, options: { daysInStage?: number; ownerId?: string } = {}) {
    const [candidate] = await db
      .insert(candidates)
      .values({ workspaceId: fx.workspaceId, firstName: "Work", lastName: randomUUID().slice(0, 6), email: `${randomUUID()}@example.test` })
      .returning({ id: candidates.id });
    const at = new Date(Date.now() - (options.daysInStage ?? 0) * DAY);
    const [application] = await db
      .insert(applications)
      .values({ workspaceId: fx.workspaceId, candidateId: candidate!.id, jobId, currentStageId: stageId, ownerId: options.ownerId, appliedAt: at, createdAt: at })
      .returning({ id: applications.id });
    await db.insert(applicationStageHistory).values({ workspaceId: fx.workspaceId, applicationId: application!.id, toStageId: stageId, createdAt: at });
    return { candidateId: candidate!.id, applicationId: application!.id, jobId };
  }
  type Person = Awaited<ReturnType<typeof person>>;

  async function thread(who: Person, ownerId: string | null, direction: "inbound" | "outbound" = "inbound") {
    const [row] = await db
      .insert(mailThreads)
      .values({ workspaceId: fx.workspaceId, source: "provider", subject: "Hello", normalizedSubject: "hello", candidateId: who.candidateId, applicationId: who.applicationId, ownerId })
      .returning({ id: mailThreads.id });
    await db.insert(mailMessages).values({ workspaceId: fx.workspaceId, threadId: row!.id, candidateId: who.candidateId, direction, fromEmail: "person@example.test", subject: "Hello", textBody: "Hi" });
  }

  const task = (who: Person | null, ownerId: string, dueDate: string, kind: "follow_up" | null = null) =>
    db.insert(tasks).values({
      workspaceId: fx.workspaceId,
      title: "Synthetic task",
      kind,
      ownerId,
      createdById: ownerId,
      dueDate: new Date(`${dueDate}T00:00:00Z`),
      candidateId: who?.candidateId,
      applicationId: who?.applicationId,
      jobId: who?.jobId,
    });

  const interview = async (who: Person, interviewerId: string, scheduledAt: Date, status: "scheduled" | "canceled" = "scheduled") => {
    const [row] = await db
      .insert(interviews)
      .values({ workspaceId: fx.workspaceId, applicationId: who.applicationId, jobId: who.jobId, candidateId: who.candidateId, interviewerId, scheduledAt, status })
      .returning({ id: interviews.id });
    return row!.id;
  };

  const request = (who: Person, userId: string, requestedById: string) =>
    db.insert(interviewFeedbackRequests).values({ workspaceId: fx.workspaceId, applicationId: who.applicationId, userId, requestedById, dueAt: new Date() });

  async function offerToApprove(who: Person, requestedById: string) {
    const [offer] = await db
      .insert(offers)
      .values({ workspaceId: fx.workspaceId, applicationId: who.applicationId, candidateId: who.candidateId, jobId: who.jobId, title: "Offer", createdById: requestedById })
      .returning({ id: offers.id });
    await db.insert(offerApprovals).values({ workspaceId: fx.workspaceId, offerId: offer!.id, requestedById, termsHash: "x" });
  }

  const hidden: Person[] = [];

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    const second = await fx.addJob();
    jobB = second.jobId;
    stagesB = second.stages;
    me = await addMember(fx.workspaceId, "owner", "me");
    scoped = await addMember(fx.workspaceId, scopedRole, "scoped");
    colleague = await addMember(fx.workspaceId, "owner", "colleague");
    users.push(me, scoped, colleague);
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: scopedRole,
      name: "Scoped",
      permissions: ["candidates:view", "jobs:view", "jobs:approve", "tasks:read", "tasks:write", "interviews:feedback", "collab:write", "offers:approve"],
      scope: { jobAccess: "assigned", departments: [], regions: [] },
    });
    await db.insert(jobHiringTeam).values(
      [me, scoped].map((userId) => ({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId, role: "recruiter" as const })),
    );
    await db.insert(jobHiringTeam).values({ workspaceId: fx.workspaceId, jobId: jobB, userId: me, role: "recruiter" });
    await db.insert(workspaceSettings).values({ organizationId: fx.workspaceId, timezone: ZONE }).onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { timezone: ZONE } });

    const today = localDateKey(NOW, ZONE);
    const yesterday = localDateKey(new Date(NOW.getTime() - DAY), ZONE);
    const tomorrow = localDateKey(new Date(NOW.getTime() + DAY), ZONE);

    for (const [userId, jobId, stages] of [
      [me, fx.jobId, fx.stages],
      [me, jobB, stagesB],
      [scoped, fx.jobId, fx.stages],
      // Assigned to them, but on a job outside their scope.
      [scoped, jobB, stagesB],
    ] as const) {
      const screening = await person(jobId, stages.screening!.id, { daysInStage: 40, ownerId: userId });
      const applied = await person(jobId, stages.applied!.id, { daysInStage: 40, ownerId: userId });
      await thread(screening, userId);
      await thread(applied, null);
      await thread(await person(jobId, stages.applied!.id, { ownerId: userId }), userId, "outbound");
      await task(applied, userId, today, "follow_up");
      await task(screening, userId, yesterday, "follow_up");
      await task(screening, userId, tomorrow, "follow_up");
      await task(applied, userId, today);
      await task(null, userId, yesterday);
      await interview(applied, userId, NOW);
      await interview(applied, userId, new Date(NOW.getTime() + HOUR), "canceled");
      await interview(applied, userId, new Date(NOW.getTime() + 2 * DAY));
      await request(applied, userId, colleague);
      await request(screening, colleague, userId);
      await offerToApprove(await person(jobId, stages.offer!.id), colleague);
      await offerToApprove(await person(jobId, stages.offer!.id), userId);
    }
    // Two applications of one person past their limit: one person to chase.
    const twice = await person(fx.jobId, fx.stages.applied!.id, { daysInStage: 40, ownerId: me });
    await db.insert(applications).values({ workspaceId: fx.workspaceId, candidateId: twice.candidateId, jobId: jobB, currentStageId: stagesB.applied!.id, ownerId: me, createdAt: new Date(Date.now() - 40 * DAY) });
    // An approver's own request is not theirs to approve.
    for (const status of ["draft", "draft"] as const) {
      const job = await fx.addJob();
      await db.execute(sql`update jobs set status = ${status} where id = ${job.jobId}`);
      await db.insert(jobApprovalRequests).values({ workspaceId: fx.workspaceId, jobId: job.jobId, requesterId: colleague, approverId: me });
    }

    // Trashed and anonymized people, with one of every kind of record.
    for (const column of ["deletedAt", "anonymizedAt"] as const) {
      const gone = await person(fx.jobId, fx.stages.screening!.id, { daysInStage: 40, ownerId: me });
      await thread(gone, me);
      await task(gone, me, today, "follow_up");
      await interview(gone, me, NOW);
      await request(gone, me, colleague);
      await request(gone, colleague, me);
      await offerToApprove(gone, colleague);
      await db.update(candidates).set({ [column]: new Date() }).where(eq(candidates.id, gone.candidateId));
      hidden.push(gone);
    }
  }, 120_000);

  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
    await removeUsers(users);
  });

  it("counts, for every row, exactly what its link opens", async () => {
    const work = await getWork(await owner(), { now: NOW });
    expect(work.failed).toEqual([]);
    expect(Object.fromEntries(work.rows.map((row) => [row.kind, row.count]))).toEqual({
      // Four screening people, whoever owns them, and two requests for my feedback.
      review: 6,
      replies: 4,
      followUps: 4,
      interviews: 2,
      feedbackOwed: 2,
      feedbackAsked: 2,
      // The applied ones; a follow-up set for tomorrow quiets the screening ones.
      stalled: 3,
      offerApprovals: 6,
      jobApprovals: 2,
      tasks: 4,
    });
    for (const row of work.rows) {
      await owner();
      expect([row.kind, await destination(work, row.kind)]).toEqual([row.kind, row.count]);
    }
  }, 60_000);

  it("shows a restricted role only what is inside its jobs", async () => {
    const work = await getWork(await restricted(), { now: NOW });
    expect(work.failed).toEqual([]);
    expect(count(work, "review")).toBe(3);
    expect(count(work, "replies")).toBe(2);
    expect(count(work, "interviews")).toBe(1);
    expect(count(work, "offerApprovals")).toBe(3);
    expect(count(work, "jobApprovals")).toBe(0);
    for (const row of work.rows) {
      await restricted();
      expect([row.kind, await destination(work, row.kind)]).toEqual([row.kind, row.count]);
    }
  }, 60_000);

  it("has no rows the role may not see, and no empty ones", async () => {
    const nobody = await getWork({ ...(await owner()), permissions: [] }, { now: NOW });
    expect(nobody).toEqual({ available: false, rows: [], failed: [] });
    const tasksOnly = await getWork({ ...(await owner()), permissions: ["tasks:read"] }, { now: NOW });
    expect(tasksOnly.rows.map((row) => row.kind)).toEqual(["followUps", "tasks"]);
    const fresh = await getWork(await actorOf(colleague, "owner", other.workspaceId), { now: NOW });
    expect(fresh).toEqual({ available: true, rows: [], failed: [] });
  });

  it("reads nothing from another workspace", async () => {
    // The same person id asking from a workspace where they have no records.
    const work = await getWork(await actorOf(me, "owner", other.workspaceId), { now: NOW });
    expect(work.rows).toEqual([]);
  });

  it("does not let someone else's feedback clear or reveal anything", async () => {
    const before = await getWork(await owner(), { now: NOW });
    const queue = await getReviewQueue(await owner());
    const target = queue.items.find((item) => item.action === "resumeReview")!;
    await db.insert(scorecards).values({ workspaceId: fx.workspaceId, candidateId: target.candidateId, applicationId: target.applicationId, stageName: target.stage, authorId: colleague, rating: "weak" });
    const after = await getWork(await owner(), { now: NOW });
    expect(count(after, "review")).toBe(count(before, "review"));
    const item = (await getReviewQueue(await owner())).items.find((row) => row.applicationId === target.applicationId);
    expect(Object.keys(item!)).not.toContain("rating");
  });

  it("applies the review rules exactly as written in rules.ts", async () => {
    const rows: ReviewStageRow[] = [];
    const scored: { applicationId: string; stageId: string | null; stageName: string | null }[] = [];
    const add = async (kind: "screening" | "interview", card: "none" | "stageId" | "name" | "other", asked: boolean, met: boolean) => {
      const stage = stagesB[kind]!;
      const who = await person(jobB, stage.id);
      if (card !== "none") {
        const value = { applicationId: who.applicationId, stageId: card === "stageId" ? stage.id : null, stageName: card === "other" ? "Another stage" : stage.name };
        scored.push(value);
        await db.insert(scorecards).values({ workspaceId: fx.workspaceId, candidateId: who.candidateId, authorId: me, rating: "strong", ...value });
      }
      if (asked) await request(who, me, colleague);
      if (met) {
        const interviewId = await interview(who, colleague, new Date(Date.now() - 3 * DAY));
        await db.insert(interviewFeedbackRequests).values({ workspaceId: fx.workspaceId, interviewId, userId: me, dueAt: new Date() });
      }
      rows.push({ applicationId: who.applicationId, stageId: stage.id, stageName: stage.name, kind, hasInterview: met, owesInterviewFeedback: met, owesRequestedFeedback: asked });
    };
    for (const kind of ["screening", "interview"] as const) {
      for (const card of ["none", "stageId", "name", "other"] as const) {
        for (const asked of [false, true]) {
          for (const met of [false, true]) await add(kind, card, asked, met);
        }
      }
    }
    const mine = indexMyScorecards(scored);
    const listed = new Set((await getReviewQueue(await owner())).items.map((item) => item.applicationId));
    expect(rows.filter((row) => listed.has(row.applicationId)).map((row) => row.applicationId)).toEqual(
      rows.filter((row) => isPendingMyReview(row, mine)).map((row) => row.applicationId),
    );
  }, 60_000);

  it("keeps a count that fails out of the card, and says which", async () => {
    const actor = await owner();
    const locker = createDatabaseClient(process.env.DATABASE_URL!);
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    let locked = () => {};
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const lock = locker.db.transaction(async (tx) => {
      await tx.execute(sql`lock table tasks in access exclusive mode`);
      locked();
      await released;
    });
    try {
      await isLocked;
      const work = await getWork(actor, { now: NOW, timeoutMs: 1_500 });
      // "Stalled" reads tasks too: a follow-up keeps someone out of it.
      expect(work.failed).toEqual(["followUps", "stalled", "tasks"]);
      expect(count(work, "replies")).toBeGreaterThan(0);
      expect(work.rows.map((row) => row.kind)).not.toContain("tasks");
    } finally {
      release();
      await lock;
      await locker.sql.end();
    }
  }, 30_000);

  describe("today", () => {
    let traveller: string;
    let who: Person;

    beforeAll(async () => {
      traveller = await addMember(fx.workspaceId, "owner", "traveller");
      users.push(traveller);
      await db.insert(notificationPreferences).values({ workspaceId: fx.workspaceId, userId: traveller, timezone: "America/Sao_Paulo" });
      who = await person(fx.jobId, fx.stages.applied!.id);
    });

    const at = (instant: string) => new Date(instant);
    const todays = async (instant: string, kind: WorkKind) =>
      count(await getWork(await actorOf(traveller, "owner"), { now: at(instant) }), kind);

    it("turns at the person's midnight, not the server's or the workspace's", async () => {
      // 23:30 on the 10th in São Paulo, already the 11th in Madrid and in UTC.
      await interview(who, traveller, at("2031-06-11T02:30:00Z"));
      await task(who, traveller, "2031-06-11", "follow_up");
      expect(await todays("2031-06-10T12:00:00Z", "interviews")).toBe(1);
      expect(await todays("2031-06-11T02:59:00Z", "interviews")).toBe(1);
      expect(await todays("2031-06-11T03:00:00Z", "interviews")).toBe(0);
      expect(await todays("2031-06-11T02:59:00Z", "followUps")).toBe(0);
      expect(await todays("2031-06-11T03:00:00Z", "followUps")).toBe(1);
    });

    it("counts the short and the long day of a clock change", async () => {
      await db.update(notificationPreferences).set({ timezone: ZONE }).where(eq(notificationPreferences.userId, traveller));
      // Madrid, 28 March 2032 has 23 hours: 22:00Z on the 28th is already the 29th.
      await interview(who, traveller, at("2032-03-28T21:59:00Z"));
      await interview(who, traveller, at("2032-03-28T22:00:00Z"));
      expect(await todays("2032-03-28T12:00:00Z", "interviews")).toBe(1);
      // 31 October 2032 has 25 hours, from 22:00Z on the 30th to 23:00Z.
      await interview(who, traveller, at("2032-10-30T22:00:00Z"));
      await interview(who, traveller, at("2032-10-31T22:59:00Z"));
      await interview(who, traveller, at("2032-10-31T23:00:00Z"));
      expect(await todays("2032-10-31T12:00:00Z", "interviews")).toBe(2);
    });
  });
});
