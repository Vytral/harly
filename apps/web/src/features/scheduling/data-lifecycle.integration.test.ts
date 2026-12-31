import { and, eq, like } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  applications,
  calendarBusyCache,
  calendarFeeds,
  candidates,
  db,
  deleteMemberAvailability,
  interviewHolds,
  interviewInvitations,
  interviews,
  member,
  notifications,
  rateLimitBuckets,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const session = vi.hoisted(() => ({ context: {} as Record<string, unknown> }));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: async () => session.context,
  getWorkspaceContextOrNull: async () => session.context,
}));
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));

import { mergeCandidates } from "@/features/candidates/merge";
import { updateMemberAccessAction } from "@/features/workspaces/actions";
import { restoreCandidate, trashCandidate } from "@/features/candidates/data";
import { buildCandidateDataExport } from "@/features/privacy/candidate-export";
import { withoutPeople } from "@/lib/interviews/sync-ledger";

import { bookInvitation } from "./booking";
import { pruneSchedulingData } from "./data-retention";
import { createInvitation, previewSlots } from "./invitations";
import { notifyUnavailableInterviewers } from "./unavailable-interviewers";
import { expireInvitations } from "./upkeep";

const DAY = 86_400_000;

it("keeps no address or query string of a provider's answer in the attempt ledger", () => {
  expect(
    withoutPeople("409 for ada.lovelace+x@example.test, guest bo%40example.test at https://api.example.test/e?sendTo=ada@example.test"),
  ).toBe("409 for [address], guest [address] at https://api.example.test/e");
});

describe.skipIf(!runPipelineIntegration)("the life of scheduling data (database)", () => {
  let fx: InterviewFixture;
  let other: InterviewFixture;
  let ana: string;

  const ctx = () => ({ workspaceId: fx.workspaceId, actorUserId: fx.userId });
  const rules = () => ({
    v: 1 as const,
    type: "technical" as const,
    mode: "video" as const,
    durationMins: 60,
    horizonDays: 14,
    groups: [{ mode: "all" as const, userIds: [ana] }],
  });
  const person = () => fx.addApplication({ stageId: fx.stages.interview!.id });
  const times = async () =>
    (await previewSlots(ctx(), { applicationId: fx.applicationId, rules: rules(), all: true })).slots;
  const invite = async (applicationId: string, offered: string[]) =>
    (
      await createInvitation(ctx(), {
        applicationId,
        rules: rules(),
        offeredSlots: offered.map((start) => ({ start, end: start })),
        holdSlots: true,
        sendEmail: false,
      })
    ).invitation;
  const rowOf = async (id: string) =>
    (await db.select().from(interviewInvitations).where(eq(interviewInvitations.id, id)))[0]!;
  const holds = (invitationId: string) =>
    db.select().from(interviewHolds).where(eq(interviewHolds.invitationId, invitationId));
  const book = async (id: string, startsAt: string) => {
    const row = await rowOf(id);
    return bookInvitation({ invitationId: id, tokenVersion: row.tokenVersion, startsAt: new Date(startsAt), timeZone: "Europe/Madrid" });
  };
  const merge = (survivorId: string, duplicateId: string) =>
    mergeCandidates({ workspaceId: fx.workspaceId, actorUserId: fx.userId, survivorId, duplicateId });
  const interviewAt = (who: { applicationId: string; candidateId: string }, at: Date, jobId = fx.jobId) =>
    db
      .insert(interviews)
      .values({ workspaceId: fx.workspaceId, ...who, jobId, interviewerId: ana, scheduledAt: at, status: "scheduled" })
      .returning({ id: interviews.id });
  const otherJob = async () => {
    const job = await fx.addJob();
    const added = await fx.addApplication({ stageId: job.stages.interview!.id, jobId: job.jobId });
    return { ...added, jobId: job.jobId };
  };

  beforeAll(async () => {
    other = await createInterviewFixture();
  });
  afterAll(async () => {
    await other.cleanup();
  });
  beforeEach(async () => {
    fx = await createInterviewFixture();
    ana = await fx.addMember();
    session.context = {
      organization: { id: fx.workspaceId, name: "Fixture" },
      user: { id: fx.userId, email: "fixture@example.test", name: "Fixture" },
      membership: { id: "m", role: "owner" },
      session: { token: "s" },
      role: "owner",
      roleKey: "owner",
    };
  });
  afterEach(async () => {
    await fx.cleanup();
  });

  describe("merge", () => {
    it("stops every link sent to the duplicate, a booking's too, and frees what the survivor can no longer use", async () => {
      const survivor = await person();
      const duplicate = await otherJob();
      const free = await times();
      const open = await invite(duplicate.applicationId, [free[10]!]);
      // The survivor holds a time that the duplicate's interview occupies.
      const waiting = await invite(survivor.applicationId, [free[0]!]);
      await interviewAt(duplicate, new Date(free[0]!), duplicate.jobId);
      const before = await rowOf(open.id);

      await merge(survivor.candidateId, duplicate.candidateId);
      expect(await rowOf(open.id)).toMatchObject({ status: "revoked", tokenVersion: before.tokenVersion + 1 });
      expect(await holds(open.id)).toEqual([]);
      expect(await holds(waiting.id)).toEqual([]);

      const third = await otherJob();
      const theirs = await invite(third.applicationId, [free[30]!]);
      await book(theirs.id, free[30]!);
      const version = (await rowOf(theirs.id)).tokenVersion;
      await merge(survivor.candidateId, third.candidateId);
      expect(await rowOf(theirs.id)).toMatchObject({ status: "booked", tokenVersion: version + 1, candidateId: survivor.candidateId });
    });

    it("refuses to merge two interviews into the same hour of one person", async () => {
      const survivor = await person();
      const duplicate = await otherJob();
      const at = new Date(Date.now() + 3 * DAY);
      await interviewAt(survivor, at);
      const [theirs] = await interviewAt(duplicate, new Date(at.getTime() + 15 * 60_000), duplicate.jobId);
      await expect(merge(survivor.candidateId, duplicate.candidateId)).rejects.toThrow(/same time/);
      await db.update(interviews).set({ status: "canceled" }).where(eq(interviews.id, theirs!.id));
      await merge(survivor.candidateId, duplicate.candidateId);
    });

    it("waits for a booking under way instead of blocking it", async () => {
      const survivor = await person();
      const duplicate = await otherJob();
      let merging!: ReturnType<typeof merge>;
      // What a booking does: the application first, then a row that refers to the candidate.
      await db.transaction(async (tx) => {
        await tx.select({ id: applications.id }).from(applications).where(eq(applications.id, duplicate.applicationId)).for("share");
        merging = merge(survivor.candidateId, duplicate.candidateId);
        merging.catch(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, 300));
        // Fails at once if the merge already holds the candidate.
        await tx
          .select({ id: candidates.id })
          .from(candidates)
          .where(eq(candidates.id, duplicate.candidateId))
          .for("key share", { noWait: true });
      });
      await expect(merging).resolves.toMatchObject({ survivorId: survivor.candidateId });
    });

    it("leaves no open link behind when the duplicate books while it is merged", async () => {
      const survivor = await person();
      const duplicate = await otherJob();
      const free = await times();
      const invitation = await invite(duplicate.applicationId, [free[5]!]);
      const [merged, booking] = await Promise.allSettled([
        merge(survivor.candidateId, duplicate.candidateId),
        book(invitation.id, free[5]!),
      ]);
      expect(merged.status).toBe("fulfilled");
      const row = await rowOf(invitation.id);
      expect(row.candidateId).toBe(survivor.candidateId);
      expect(row.status).not.toBe("open");
      const booked = booking.status === "fulfilled" && booking.value.status === "booked";
      expect(row.status).toBe(booked ? "booked" : "revoked");
      expect(await db.$count(interviews, eq(interviews.candidateId, survivor.candidateId))).toBe(booked ? 1 : 0);
      expect(await holds(invitation.id)).toEqual([]);
    });
  });

  describe("trash and restore", () => {
    it("frees the reserved times for others and does not let two links block each other afterwards", async () => {
      const first = await person();
      const second = await person();
      const [slot] = await times();
      const one = await invite(first.applicationId, [slot!]);
      expect((await trashCandidate(first.candidateId)).ok).toBe(true);
      const two = await invite(second.applicationId, [slot!]);
      expect((await restoreCandidate(first.candidateId)).ok).toBe(true);
      expect(await holds(one.id)).toEqual([]);
      expect(await rowOf(one.id)).toMatchObject({ status: "open" });
      expect(await book(two.id, slot!)).toMatchObject({ status: "booked" });
      // The restored link stays, and no longer offers what was taken.
      expect(await book(one.id, slot!)).toMatchObject({ status: "taken" });
    });

    it("tells nobody when the link of a trashed candidate lapses", async () => {
      const gone = await person();
      const [slot] = await times();
      const invitation = await invite(gone.applicationId, [slot!]);
      await trashCandidate(gone.candidateId);
      await expireInvitations({ now: new Date(Date.now() + 40 * DAY), only: { workspaceId: fx.workspaceId } });
      expect(await rowOf(invitation.id)).toMatchObject({ status: "expired" });
      expect(await db.$count(notifications, and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.type, "interview.invitation_expired")))).toBe(0);
    });
  });

  describe("what is only kept for a while", () => {
    it("clears old notes, spent counters and stale busy times, also when two runs overlap", async () => {
      const now = new Date();
      const old = await person();
      const recent = await person();
      const free = await times();
      const [a, b] = [free[0], free[10]];
      const first = await invite(old.applicationId, [a!]);
      const second = await invite(recent.applicationId, [b!]);
      const lapsed = (id: string, days: number) =>
        db
          .update(interviewInvitations)
          .set({ status: "expired", candidateNote: "none of these", candidateTimeZone: "Europe/Madrid", noteAt: now, updatedAt: new Date(now.getTime() - days * DAY) })
          .where(eq(interviewInvitations.id, id));
      await lapsed(first.id, 91);
      await lapsed(second.id, 89);
      const seconds = (days: number) => Math.floor((now.getTime() - days * DAY) / 1000);
      const counter = (key: string, resetAt = now) => ({ key, count: 1, resetAt, updatedAt: now });
      const tag = fx.workspaceId;
      await db.insert(rateLimitBuckets).values([
        counter(`interview-effects:${tag}-old:${seconds(30)}`),
        counter(`interview-effects:${tag}-new:${seconds(1)}`),
        counter(`interviewer-gone:${tag}-old:${seconds(30)}:u`),
        counter(`calendar-backoff:google:${tag}`, new Date(now.getTime() - 2 * DAY)),
        counter(`calendar-backoff:outlook:${tag}`, new Date(now.getTime() + DAY)),
        counter(`comms-log-link:${tag}`, new Date(now.getTime() - 400 * DAY)),
      ]);
      await db.insert(calendarBusyCache).values({
        workspaceId: fx.workspaceId,
        userId: ana,
        provider: "ics_feed",
        rangeStart: now,
        rangeEnd: now,
        busy: [],
        fetchedAt: new Date(now.getTime() - 2 * DAY),
      });

      await Promise.all([pruneSchedulingData(now), pruneSchedulingData(now)]);

      expect(await rowOf(first.id)).toMatchObject({ status: "expired", candidateNote: null, candidateTimeZone: null, noteAt: null });
      expect(await rowOf(second.id)).toMatchObject({ candidateNote: "none of these" });
      const left = (await db.select({ key: rateLimitBuckets.key }).from(rateLimitBuckets).where(like(rateLimitBuckets.key, `%${tag}%`)))
        .map((row) => row.key.split(":")[0] + ":" + row.key.split(":")[1])
        .sort();
      expect(left).toEqual([`calendar-backoff:outlook`, `comms-log-link:${tag}`, `interview-effects:${tag}-new`]);
      expect(await db.$count(calendarBusyCache, eq(calendarBusyCache.userId, ana))).toBe(0);
      await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.key, `%${tag}%`));
    });
  });

  describe("an interviewer who has left", () => {
    it("loses their busy times, feed and reserved times at once", async () => {
      const who = await person();
      const [slot] = await times();
      const invitation = await invite(who.applicationId, [slot!]);
      await db.insert(calendarFeeds).values({ workspaceId: fx.workspaceId, userId: ana, urlCiphertext: "c", urlIv: "i", urlTag: "t" });
      expect(await holds(invitation.id)).toHaveLength(1);
      await deleteMemberAvailability(db, fx.workspaceId, ana);
      expect(await holds(invitation.id)).toEqual([]);
      expect(await db.$count(calendarFeeds, eq(calendarFeeds.userId, ana))).toBe(0);
    });

    it.each([
      ["suspended", 1],
      ["inactive", 0],
    ] as const)("who is %s loses what was read from their calendar", async (status, feeds) => {
      const who = await person();
      const [slot] = await times();
      const invitation = await invite(who.applicationId, [slot!]);
      await db.insert(calendarFeeds).values({ workspaceId: fx.workspaceId, userId: ana, urlCiphertext: "c", urlIv: "i", urlTag: "t" });
      const [row] = await db.select({ id: member.id }).from(member).where(eq(member.userId, ana));
      expect(await updateMemberAccessAction({ memberId: row!.id, status })).toEqual({ success: true });
      expect(await holds(invitation.id)).toEqual([]);
      expect(await db.$count(calendarFeeds, eq(calendarFeeds.userId, ana))).toBe(feeds);
    });

    it("has their future interviews told to the hiring team once, however many runs and however they left", async () => {
      const who = await person();
      const later = await otherJob();
      await interviewAt(who, new Date(Date.now() + 2 * DAY));
      await interviewAt(later, new Date(Date.now() + 4 * DAY), later.jobId);
      await interviewAt(who, new Date(Date.now() - DAY));
      const run = () => notifyUnavailableInterviewers({ only: { workspaceId: fx.workspaceId } });
      const sent = () =>
        db
          .select({ userId: notifications.userId, metadata: notifications.metadata })
          .from(notifications)
          .where(and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.type, "interview.interviewer_unavailable")));
      expect(await run()).toBe(0);
      await db.update(member).set({ status: "suspended" }).where(eq(member.userId, ana));
      const [first, second] = await Promise.all([run(), run()]);
      expect(first + second).toBe(2);
      expect(await run()).toBe(0);
      const rows = await sent();
      expect(rows.length).toBeGreaterThan(0);
      expect(new Set(rows.map((row) => row.userId))).toEqual(new Set([fx.userId]));
      expect(rows.filter((row) => row.userId === fx.userId)).toHaveLength(2);
    });
  });

  it("puts what the candidate said about their interviews in their own download", async () => {
    const who = await person();
    const [interview] = await interviewAt(who, new Date(Date.now() + DAY));
    await db
      .update(interviews)
      .set({ rescheduleRequestedAt: new Date(), rescheduleRequestNote: "CANDIDATEWORDS", notes: "TEAMWORDS" })
      .where(eq(interviews.id, interview!.id));
    const data = JSON.stringify(await buildCandidateDataExport({ workspaceId: fx.workspaceId, candidateId: who.candidateId }));
    expect(data).toContain("CANDIDATEWORDS");
    expect(data).not.toContain("TEAMWORDS");
  });
});
