import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";

import {
  activityEvents,
  applications,
  candidates,
  customRoles,
  db,
  interviewFeedbackRequests,
  notifications,
  scorecards,
  workspaceSettings,
} from "@harly/db";

import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));

import { nudgeOverdueFeedback } from "@/features/interviews/feedback-delivery";
import { listOverdueFeedbackRequests } from "@/features/interviews/feedback-requests";
import { loadReviewSnapshot } from "@/features/review-session/snapshot";
import type { WorkspaceSearchActor } from "@/features/search/scope";
import type { Permission } from "@/features/workspaces/permissions";

import { listBulkFeedbackReviewers, requestFeedbackBulk } from "./bulk-request";
import { listFeedback, listFeedbackFilterOptions, listOwedApplicationIds } from "./data";
import { remindFeedbackNow } from "./remind";
import type { FeedbackFilter, FeedbackView } from "./shared";

const RECRUITER: Permission[] = [
  "candidates:view",
  "collab:write",
  "interviews:feedback",
  "jobs:view",
];
const HOUR = 3_600_000;

describe.skipIf(!runPipelineIntegration)("feedback tools (database)", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  let asker: string;
  let manager: string;
  let first: string;
  let second: string;
  let scoped: string;
  const users: string[] = [];

  const actorOf = (
    userId: string,
    permissions: Permission[] = RECRUITER,
    scope: WorkspaceSearchActor["scope"] = { jobAccess: "all", departments: [], regions: [] },
    workspaceId = fx.workspaceId,
  ): WorkspaceSearchActor => ({ workspaceId, userId, permissions, scope });
  const managerActor = () => actorOf(manager, [...RECRUITER, "interviews:manage"]);
  const assigned = { jobAccess: "assigned" as const, departments: [], regions: [] };
  const filter = (view: FeedbackView, more: Partial<FeedbackFilter> = {}): FeedbackFilter => ({
    view,
    overdue: false,
    jobId: null,
    reviewerId: null,
    ...more,
  });

  async function application() {
    return fx.addApplication({ stageId: fx.stages.applied!.id });
  }

  async function ask(
    applicationId: string,
    userId: string,
    { dueAt = new Date(Date.now() - HOUR), note = null as string | null, requestedById = asker } = {},
  ) {
    const [row] = await db
      .insert(interviewFeedbackRequests)
      .values({ workspaceId: fx.workspaceId, applicationId, userId, requestedById, dueAt, note })
      .returning({ id: interviewFeedbackRequests.id });
    return row!.id;
  }

  const request = async (id: string) =>
    (await db.select().from(interviewFeedbackRequests).where(eq(interviewFeedbackRequests.id, id)))[0]!;
  const noticesFor = (userId: string, type?: string) =>
    db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, userId),
          type ? eq(notifications.type, type) : undefined,
        ),
      );
  const overdueIds = async (now = new Date()) =>
    (await listOverdueFeedbackRequests(now, 10_000))
      .filter((row) => row.workspaceId === fx.workspaceId)
      .map((row) => row.id);
  const clear = () =>
    db.delete(interviewFeedbackRequests).where(eq(interviewFeedbackRequests.workspaceId, fx.workspaceId));

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    const tag = randomUUID().slice(0, 6);
    await db.insert(customRoles).values([
      {
        workspaceId: fx.workspaceId,
        key: `rec-${tag}`,
        name: "Recruiter fixture",
        permissions: RECRUITER,
        scope: { jobAccess: "all", departments: [], regions: [] },
      },
      {
        workspaceId: fx.workspaceId,
        key: `assigned-${tag}`,
        name: "Assigned fixture",
        permissions: RECRUITER,
        scope: assigned,
      },
    ]);
    asker = await addMember(fx.workspaceId, `rec-${tag}`, "asker");
    manager = await addMember(fx.workspaceId, `rec-${tag}`, "manager");
    first = await addMember(fx.workspaceId, `rec-${tag}`, "first");
    second = await addMember(fx.workspaceId, `rec-${tag}`, "second");
    scoped = await addMember(fx.workspaceId, `assigned-${tag}`, "scoped");
    users.push(asker, manager, first, second, scoped);
  });

  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
    await removeUsers(users);
  });

  it("lists what I owe, what I asked for and everyone's, each behind its permission", async () => {
    await clear();
    const a = await application();
    const mine = await ask(a.applicationId, first);
    const theirs = await ask(a.applicationId, second, { requestedById: manager });

    expect((await listFeedback(actorOf(first), filter("owed"))).rows.map((row) => row.id)).toEqual([mine]);
    expect((await listFeedback(actorOf(asker), filter("asked"))).rows.map((row) => row.id)).toEqual([mine]);
    const all = await listFeedback(managerActor(), filter("all"));
    expect(all.rows.map((row) => row.id).sort()).toEqual([mine, theirs].sort());
    expect(all).toMatchObject({ total: 2, overdue: 2 });

    await expect(listFeedback(actorOf(asker), filter("all"))).rejects.toThrow(/permission/);
    await expect(
      listFeedback(actorOf(first, ["candidates:view", "interviews:feedback"]), filter("asked")),
    ).rejects.toThrow(/permission/);
    await expect(
      listFeedback(actorOf(first, ["interviews:feedback"]), filter("owed")),
    ).rejects.toThrow(/permission/);
    await expect(
      listFeedbackFilterOptions(actorOf(asker), "all"),
    ).rejects.toThrow(/permission/);
  });

  it("stays inside the workspace and the role's job scope", async () => {
    await clear();
    const a = await application();
    await ask(a.applicationId, first);
    await ask(a.applicationId, scoped);

    const foreign = actorOf(manager, [...RECRUITER, "interviews:manage"], undefined, other.workspaceId);
    expect((await listFeedback(foreign, filter("all"))).rows).toEqual([]);
    expect((await listFeedback(actorOf(scoped, RECRUITER, assigned), filter("owed"))).rows).toEqual([]);
    expect(await listOwedApplicationIds(actorOf(scoped, RECRUITER, assigned), 10)).toEqual([]);
    expect(await listOwedApplicationIds(actorOf(first), 10)).toEqual([a.applicationId]);
  });

  it("pages by due time without repeating or skipping, and filters overdue and job", async () => {
    await clear();
    const due = new Date(Date.now() - 5 * HOUR);
    const ids: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const a = await application();
      // Three share one instant, so the id decides their order.
      ids.push(await ask(a.applicationId, first, { dueAt: index < 3 ? due : new Date(Date.now() + index * HOUR) }));
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await listFeedback(actorOf(first), filter("owed"), { cursor, limit: 2 });
      seen.push(...page.rows.map((row) => row.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(5);
    expect([...seen].sort()).toEqual([...ids].sort());

    const overdue = await listFeedback(actorOf(first), filter("owed", { overdue: true }));
    expect(overdue).toMatchObject({ total: 3, overdue: 3 });
    expect(overdue.rows.every((row) => row.overdueDays !== null)).toBe(true);
    const elsewhere = await listFeedback(actorOf(first), filter("owed", { jobId: randomUUID() }));
    expect(elsewhere.rows).toEqual([]);
    await expect(listFeedback(actorOf(first), filter("owed"), { cursor: "nonsense" })).rejects.toThrow();
  });

  it("closes requests with the application and the person, and reopens them on undo", async () => {
    await clear();
    const cases = ["hired", "rejected", "withdrawn", "anonymized", "deleted"] as const;
    const made: { kind: (typeof cases)[number]; id: string; applicationId: string; candidateId: string }[] = [];
    for (const kind of cases) {
      const a = await application();
      made.push({ kind, id: await ask(a.applicationId, first), ...a });
    }
    for (const row of made) {
      if (row.kind === "anonymized") {
        await db.update(candidates).set({ anonymizedAt: new Date() }).where(eq(candidates.id, row.candidateId));
      } else if (row.kind === "deleted") {
        await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, row.candidateId));
      } else {
        await db.update(applications).set({ status: row.kind }).where(eq(applications.id, row.applicationId));
      }
    }

    expect((await listFeedback(actorOf(first), filter("owed"))).total).toBe(0);
    expect(await overdueIds()).toEqual([]);
    for (const row of made) {
      expect(await remindFeedbackNow(actorOf(asker), row.id)).toEqual({ ok: false, reason: "notFound" });
      expect((await request(row.id)).reminderCount).toBe(0);
    }

    const rejected = made.find((row) => row.kind === "rejected")!;
    await db.update(applications).set({ status: "active" }).where(eq(applications.id, rejected.applicationId));
    expect((await listFeedback(actorOf(first), filter("owed"))).rows.map((row) => row.id)).toEqual([rejected.id]);
    expect(await overdueIds()).toEqual([rejected.id]);
  });

  it("reminds once a day however many press at once, and counts toward the maximum", async () => {
    await clear();
    const a = await application();
    const id = await ask(a.applicationId, first);
    const before = (await noticesFor(first, "feedback.reminder")).length;
    const now = new Date();

    const results = await Promise.all([
      ...Array.from({ length: 4 }, () => remindFeedbackNow(actorOf(asker), id, now)),
      ...Array.from({ length: 4 }, () => remindFeedbackNow(managerActor(), id, now)),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok).map((result) => !result.ok && result.reason)).toEqual(
      Array(7).fill("recently"),
    );
    expect((await request(id)).reminderCount).toBe(1);
    expect(await noticesFor(first, "feedback.reminder")).toHaveLength(before + 1);
    // The day is kept from the cron too.
    expect(await overdueIds(new Date(now.getTime() + HOUR))).toEqual([]);

    for (const day of [1, 2]) {
      const later = new Date(now.getTime() + day * 25 * HOUR);
      expect(await remindFeedbackNow(actorOf(asker), id, later)).toMatchObject({ ok: true, reminderCount: day + 1 });
    }
    const spent = new Date(now.getTime() + 100 * HOUR);
    expect(await remindFeedbackNow(actorOf(asker), id, spent)).toEqual({ ok: false, reason: "spent" });
    expect(await overdueIds(spent)).toEqual([]);
  });

  it("sends one reminder when a person and the cron reach a request together", async () => {
    await clear();
    const a = await application();
    const now = new Date();
    for (let round = 0; round < 5; round += 1) {
      await clear();
      const id = await ask(a.applicationId, second);
      const [target] = (await listOverdueFeedbackRequests(now, 10_000)).filter((row) => row.id === id);
      const before = (await noticesFor(second)).length;
      const [person, cron] = await Promise.all([
        remindFeedbackNow(actorOf(asker), id, now),
        nudgeOverdueFeedback(target!, now),
      ]);
      expect([person.ok, cron].filter(Boolean)).toHaveLength(1);
      expect((await request(id)).reminderCount).toBe(1);
      expect(await noticesFor(second)).toHaveLength(before + 1);
    }
  });

  it("lets only whoever asked or manages interviews remind", async () => {
    await clear();
    const a = await application();
    const id = await ask(a.applicationId, first);
    const refused = { ok: false, reason: "notFound" };
    expect(await remindFeedbackNow(actorOf(second), id)).toEqual(refused);
    expect(await remindFeedbackNow(actorOf(first), id)).toEqual(refused);
    expect(
      await remindFeedbackNow(actorOf(asker, ["candidates:view", "interviews:feedback"]), id),
    ).toEqual(refused);
    expect(
      await remindFeedbackNow(actorOf(manager, [...RECRUITER, "interviews:manage"], undefined, other.workspaceId), id),
    ).toEqual(refused);
    expect(await remindFeedbackNow(actorOf(scoped, [...RECRUITER, "interviews:manage"], assigned), id)).toEqual(refused);
    expect((await request(id)).reminderCount).toBe(0);
    expect(await remindFeedbackNow(managerActor(), id)).toMatchObject({ ok: true });
  });

  it("keeps the reminder when the reviewer can no longer see the person", async () => {
    await clear();
    const a = await application();
    const id = await ask(a.applicationId, scoped);
    expect(await remindFeedbackNow(actorOf(asker), id)).toEqual({ ok: false, reason: "unreachable" });
    expect((await request(id)).reminderCount).toBe(0);
  });

  it("gives someone who owes feedback no ratings, answers or colleagues' notes", async () => {
    await clear();
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, blindFeedbackEnabled: true })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { blindFeedbackEnabled: true } });
    const a = await application();
    await db.insert(scorecards).values({
      workspaceId: fx.workspaceId,
      candidateId: a.candidateId,
      applicationId: a.applicationId,
      authorId: second,
      stageName: "Applied",
      rating: "strong",
      comment: "Secret verdict",
    });
    await ask(a.applicationId, first);
    await ask(a.applicationId, manager, { note: "I think they are weak, check" });

    const owing = await listFeedback(actorOf(first), filter("owed"));
    const asked = await listFeedback(actorOf(first, [...RECRUITER, "interviews:manage"]), filter("all"));
    for (const page of [owing, asked]) {
      expect(JSON.stringify(page)).not.toMatch(/Secret verdict|strong|weak/);
    }
    const free = await listFeedback(actorOf(asker, [...RECRUITER, "interviews:manage"]), filter("all"));
    expect(free.rows.some((row) => row.note === "I think they are weak, check")).toBe(true);
  });

  it("asks about many applications, with a result for each and one notice per reviewer", async () => {
    await clear();
    const open = [await application(), await application(), await application()];
    const closed = await fx.addApplication({ stageId: fx.stages.applied!.id, status: "rejected" });
    const foreign = await other.addApplication({ stageId: other.stages.applied!.id });
    const before = [(await noticesFor(first)).length, (await noticesFor(second)).length];
    const requestKey = randomUUID();
    const input = {
      applicationIds: [...open.map((a) => a.applicationId), closed.applicationId, foreign.applicationId],
      reviewerIds: [first, second],
      note: "Should we interview them?",
      dueAt: new Date(Date.now() + 48 * HOUR),
      requestKey,
    };

    const [result] = await Promise.all([
      requestFeedbackBulk(actorOf(asker), input),
      requestFeedbackBulk(actorOf(asker), input),
    ]);

    expect(result.counts).toEqual({ done: 3, skipped: 2, failed: 0 });
    const byId = new Map(result.items.map((item) => [item.id, item]));
    expect(byId.get(closed.applicationId)).toMatchObject({ status: "skipped" });
    expect(byId.get(foreign.applicationId)).toMatchObject({ status: "skipped", label: "" });
    const rows = await db
      .select()
      .from(interviewFeedbackRequests)
      .where(eq(interviewFeedbackRequests.workspaceId, fx.workspaceId));
    expect(rows).toHaveLength(6);
    for (const [index, reviewer] of [first, second].entries()) {
      const notices = await noticesFor(reviewer);
      expect(notices).toHaveLength(before[index]! + 1);
      const notice = notices.find((row) => row.type === "feedback.requested_many")!;
      expect(notice.title).toContain("3 candidates");
      expect(`${notice.title} ${notice.body}`).not.toMatch(/Should we interview|Fixture [a-f0-9]{6}/);
      const link = new URL(notice.href!, "https://harly.test");
      expect(link.searchParams.get("ids")!.split(",").sort()).toEqual(
        open.map((a) => a.applicationId).sort(),
      );
    }
    expect(
      await db
        .select()
        .from(activityEvents)
        .where(
          and(
            inArray(activityEvents.entityId, [closed.applicationId, foreign.applicationId]),
            eq(activityEvents.type, "feedback.requested"),
          ),
        ),
    ).toEqual([]);
  });

  it("refuses a bulk request without permission, from outside the scope, too large or to oneself", async () => {
    await clear();
    const a = await application();
    const base = { applicationIds: [a.applicationId], reviewerIds: [first], requestKey: randomUUID() };
    await expect(
      requestFeedbackBulk(actorOf(asker, ["candidates:view"]), base),
    ).rejects.toThrow(/permission/);
    await expect(
      listBulkFeedbackReviewers(actorOf(asker, ["collab:write"]), base.applicationIds),
    ).rejects.toThrow(/permission/);
    await expect(
      requestFeedbackBulk(actorOf(asker), { ...base, reviewerIds: [asker] }),
    ).rejects.toThrow(/yourself/);
    await expect(
      requestFeedbackBulk(actorOf(asker), { ...base, applicationIds: Array.from({ length: 51 }, () => randomUUID()) }),
    ).rejects.toThrow(/at most 50/);
    await expect(
      requestFeedbackBulk(actorOf(asker), { ...base, reviewerIds: [other.userId] }),
    ).rejects.toThrow(/access/);

    const outside = await requestFeedbackBulk(
      actorOf(scoped, RECRUITER, assigned),
      base,
    ).catch((error: Error) => error);
    // Nothing is visible to them, so nobody can be named.
    expect(outside).toBeInstanceOf(Error);
    expect(
      await db
        .select()
        .from(interviewFeedbackRequests)
        .where(eq(interviewFeedbackRequests.workspaceId, fx.workspaceId)),
    ).toEqual([]);

    const reviewers = await listBulkFeedbackReviewers(actorOf(asker), base.applicationIds);
    expect(reviewers.map((row) => row.userId)).toContain(first);
    expect(reviewers.map((row) => row.userId)).not.toContain(asker);
    expect(reviewers.map((row) => row.userId)).not.toContain(scoped);
  });

  it("gives whoever opens a shared review link only what their role allows", async () => {
    const a = await application();
    const source = { kind: "ids" as const, applicationIds: [a.applicationId] };
    expect((await loadReviewSnapshot(actorOf(first), source)).items).toHaveLength(1);
    expect(await loadReviewSnapshot(actorOf(scoped, RECRUITER, assigned), source)).toMatchObject({
      items: [],
      total: 0,
    });
  });
});
