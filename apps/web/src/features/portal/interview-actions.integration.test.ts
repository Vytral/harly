import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { activityEvents, db, interviews, notifications } from "@harly/db";

import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const session = vi.hoisted(() => ({ workspaceId: "", candidateId: "" }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "portal-token" }) }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/portal-auth", () => ({
  PORTAL_SESSION_COOKIE: "portal",
  resolvePortalSession: async () => ({ ...session }),
}));

import { confirmInterviewAttendanceAction, requestInterviewRescheduleAction } from "./interview-actions";

describe.skipIf(!runPipelineIntegration)("a candidate's answer to an interview (database)", () => {
  let fx: PipelineFixture;
  let interviewId: string;
  let interviewer: string;
  let scheduledAt: Date;
  const seen = () => ({ interviewId, scheduledAt: scheduledAt.toISOString() });

  const notificationCount = async () =>
    (
      await db
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(eq(notifications.workspaceId, fx.workspaceId), eq(notifications.userId, interviewer)))
    ).length;

  const activityCount = async () =>
    (
      await db
        .select({ id: activityEvents.id })
        .from(activityEvents)
        .where(sql`${activityEvents.metadata}->>'interviewId' = ${interviewId}`)
    ).length;
  const stored = async () => (await db.select().from(interviews).where(eq(interviews.id, interviewId)))[0]!;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    interviewer = await addMember(fx.workspaceId, "admin", "interviewer");
  });

  beforeEach(async () => {
    await db.delete(notifications).where(eq(notifications.workspaceId, fx.workspaceId));
    const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    scheduledAt = new Date(Date.now() + 2 * 86_400_000);
    const [row] = await db
      .insert(interviews)
      .values({
        workspaceId: fx.workspaceId,
        applicationId,
        jobId: fx.jobId,
        candidateId,
        interviewerId: interviewer,
        scheduledAt,
      })
      .returning({ id: interviews.id });
    interviewId = row!.id;
    session.workspaceId = fx.workspaceId;
    session.candidateId = candidateId;
  });

  afterAll(async () => {
    await fx?.cleanup();
    await removeUsers([interviewer]);
  });

  it("notifies the team once, however often the candidate asks in a short time", async () => {
    expect(await requestInterviewRescheduleAction({ ...seen(), note: "Sorry, a clash" })).toEqual({ ok: true });
    expect(await notificationCount()).toBe(1);

    expect(await requestInterviewRescheduleAction({ ...seen(), note: "Sorry, a clash at 3pm" })).toEqual({ ok: true });
    expect(await requestInterviewRescheduleAction({ ...seen(), note: "Still a clash" })).toEqual({ ok: true });
    expect(await notificationCount()).toBe(1);

    expect((await stored()).rescheduleRequestNote).toBe("Still a clash");
  });

  it("records one request when the same one is sent twice at once", async () => {
    const results = await Promise.all([
      requestInterviewRescheduleAction({ ...seen(), note: "A clash" }),
      requestInterviewRescheduleAction({ ...seen(), note: "A clash" }),
    ]);
    expect(results).toEqual([{ ok: true }, { ok: true }]);
    expect(await notificationCount()).toBe(1);
    expect(await activityCount()).toBe(1);
  });

  it("confirms the interview on screen once", async () => {
    expect(await confirmInterviewAttendanceAction(seen())).toEqual({ ok: true });
    expect(await confirmInterviewAttendanceAction(seen())).toEqual({ ok: true });
    expect((await stored()).candidateConfirmedAt).toBeInstanceOf(Date);
    expect(await activityCount()).toBe(1);
  });

  it("takes no answer once the interview has started", async () => {
    scheduledAt = new Date(Date.now() - 60_000);
    await db.update(interviews).set({ scheduledAt }).where(eq(interviews.id, interviewId));
    expect(await confirmInterviewAttendanceAction(seen())).toEqual({ ok: false, error: "notAvailable", stale: true });
    expect(await activityCount()).toBe(0);
  });

  const answers = {
    confirm: () => confirmInterviewAttendanceAction(seen()),
    reschedule: () => requestInterviewRescheduleAction({ ...seen(), note: "A clash" }),
  };
  const changes = {
    cancelled: { status: "canceled" as const },
    moved: { scheduledAt: new Date(Date.now() + 5 * 86_400_000) },
  };

  /** Start `answer` while the team's change is written but not yet committed. */
  async function answerDuring(change: Partial<typeof interviews.$inferInsert>, answer: () => Promise<unknown>) {
    let pending: Promise<unknown> | undefined;
    await db.transaction(async (tx) => {
      await tx.update(interviews).set(change).where(eq(interviews.id, interviewId));
      pending = answer();
      // Let the answer read the interview and block on the locked row.
      await vi.waitFor(
        async () => {
          const [{ waiting }] = (await db.execute(sql`
            select count(*)::int as waiting from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock' and query ilike '%"interviews"%'
          `)) as unknown as [{ waiting: number }];
          expect(waiting).toBeGreaterThan(0);
        },
        { timeout: 5_000, interval: 20 },
      );
    });
    return pending;
  }

  for (const [answerName, answer] of Object.entries(answers)) {
    for (const [changeName, change] of Object.entries(changes)) {
      it(`refuses to ${answerName} an interview ${changeName} at the same moment, and tells nobody`, async () => {
        expect(await answerDuring(change, answer)).toEqual({ ok: false, error: "changed", stale: true });
        expect(await stored()).toMatchObject({ ...change, candidateConfirmedAt: null, rescheduleRequestedAt: null });
        expect(await activityCount()).toBe(0);
        expect(await notificationCount()).toBe(0);
      });

      it(`refuses to ${answerName} from a page opened before the interview was ${changeName}`, async () => {
        await db.update(interviews).set(change).where(eq(interviews.id, interviewId));
        expect(await answer()).toMatchObject({ ok: false, stale: true });
        expect(await activityCount()).toBe(0);
        expect(await notificationCount()).toBe(0);
      });
    }
  }
});
