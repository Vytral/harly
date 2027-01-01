import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import {
  activityEvents,
  applications,
  candidatePortalNotifications,
  candidates,
  customRoles,
  db,
  emailOutbox,
  jobHiringTeam,
  member,
  notifications,
  user,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

import type { CommsSettings } from "./settings";

const overrides = vi.hoisted(() => ({ value: {} as Partial<CommsSettings> }));
vi.mock("./settings", async (importOriginal) => {
  const real = await importOriginal<typeof import("./settings")>();
  return {
    readCommsSettings: async (...args: Parameters<typeof real.readCommsSettings>) => ({
      ...(await real.readCommsSettings(...args)),
      ...overrides.value,
    }),
  };
});
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  emitRealtimeInvalidation: vi.fn(async () => undefined),
}));

import { decide, decideMany, type DecideInput } from "./decide";
import { notify } from "./notify";
import { rejectionHold } from "./rejection-hold";

describe.skipIf(!runPipelineIntegration)("comms decide and notify (database)", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  const users: string[] = [];
  const ids = {} as Record<
    "owner" | "admin" | "teammate" | "scoped" | "outsideScope" | "noCandidates" | "suspended" | "applicant",
    string
  >;

  async function addMember(
    workspaceId: string,
    role: string,
    options: { status?: "active" | "suspended"; email?: string; onTeam?: boolean } = {},
  ) {
    const id = `member-${randomUUID()}`;
    users.push(id);
    await db.insert(user).values({
      id,
      name: id,
      email: options.email ?? `${id}@example.test`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.insert(member).values({
      id,
      organizationId: workspaceId,
      userId: id,
      role,
      status: options.status ?? "active",
      createdAt: new Date(),
    });
    if (options.onTeam) {
      await db.insert(jobHiringTeam).values({ workspaceId, jobId: fx.jobId, userId: id });
    }
    return id;
  }

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    await db.insert(customRoles).values([
      {
        workspaceId: fx.workspaceId,
        key: "assigned-only",
        name: "Assigned only",
        permissions: ["candidates:view", "jobs:view"],
        scope: { jobAccess: "assigned" },
      },
      {
        workspaceId: fx.workspaceId,
        key: "jobs-only",
        name: "Jobs only",
        permissions: ["jobs:view"],
        scope: {},
      },
    ]);
    ids.owner = await addMember(fx.workspaceId, "owner");
    ids.admin = await addMember(fx.workspaceId, "admin");
    ids.teammate = await addMember(fx.workspaceId, "recruiter", { onTeam: true });
    ids.scoped = await addMember(fx.workspaceId, "assigned-only", { onTeam: true });
    ids.outsideScope = await addMember(fx.workspaceId, "assigned-only");
    ids.noCandidates = await addMember(fx.workspaceId, "jobs-only", { onTeam: true });
    ids.suspended = await addMember(fx.workspaceId, "recruiter", { onTeam: true, status: "suspended" });
    ids.applicant = await addMember(fx.workspaceId, "recruiter", {
      onTeam: true,
      email: `internal-${fx.workspaceId}@example.test`,
    });
  });
  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
    for (const id of users) await db.delete(user).where(eq(user.id, id));
  });
  beforeEach(() => {
    overrides.value = {};
  });

  const add = (stage: "screening" | "interview" = "screening") =>
    fx.addApplication({ stageId: fx.stages[stage]!.id });
  const move = (
    applicationId: string,
    extra: Partial<DecideInput> = {},
    workspaceId = fx.workspaceId,
  ): DecideInput => ({
    workspaceId,
    actorUserId: null,
    surface: "api",
    event: {
      kind: "stage_move",
      applicationId,
      fromStageId: fx.stages.screening!.id,
      toStageId: fx.stages.interview!.id,
    },
    ...extra,
  });
  const newApplication = (applicationId: string, extra: Partial<DecideInput> = {}): DecideInput => ({
    workspaceId: fx.workspaceId,
    actorUserId: null,
    surface: "system",
    event: { kind: "team", type: "application.new", applicationId },
    ...extra,
  });
  const byUser = (team: Awaited<ReturnType<typeof decide>>["team"]) =>
    Object.fromEntries(team.map((row) => [row.userId, `${row.because}:${row.email.mode}`]));

  it("applies the stored rule, the stage's before the job's before the workspace's", async () => {
    const { applicationId } = await add();
    const to = fx.stages.interview!.id;
    const now = new Date("2026-12-27T10:00:00Z");

    overrides.value = { stageEmailPolicy: "never" };
    for (const surface of ["dashboard", "api", "mcp", "automation"] as const) {
      expect((await decide(move(applicationId, { surface, choice: "send" }))).candidate).toMatchObject({
        send: false,
        reason: "policy_never",
      });
    }

    overrides.value = { stageEmailPolicy: "ask" };
    expect(await decide(move(applicationId))).toMatchObject({
      mode: "ask",
      candidate: { send: false, reason: "needs_choice" },
    });
    expect((await decide(move(applicationId, { surface: "dashboard" }))).askUser).toBe(true);

    overrides.value = { stageEmailPolicy: "automatic", candidateSenderMode: "workspace" };
    expect((await decide(move(applicationId, { surface: "dashboard", now }))).candidate).toEqual({
      send: true,
      sendAt: new Date("2026-12-27T10:02:00Z"),
      sender: "workspace",
      holdReason: "grace_period",
      portal: false,
    });

    // A workspace that never sends cannot be loosened below.
    overrides.value = {
      stageEmailPolicy: "never",
      stageModes: new Map([[to, { stage: "automatic", job: "automatic" }]]),
    };
    expect(await decide(move(applicationId))).toMatchObject({
      mode: "never",
      candidate: { send: false, reason: "policy_never" },
    });

    overrides.value = {
      stageEmailPolicy: "ask",
      stageModes: new Map([[to, { stage: null, job: "automatic" }]]),
      stageEmailDelayMinutes: 0,
    };
    expect((await decide(move(applicationId))).candidate).toMatchObject({ send: true, sendAt: null });
    overrides.value.stageModes = new Map([[to, { stage: "never", job: "automatic" }]]);
    expect((await decide(move(applicationId))).mode).toBe("never");
  });

  it("holds unattended candidate mail behind a delayed rejection", async () => {
    const held = await add();
    const second = await fx.addJob();
    const [open] = await db
      .insert(applications)
      .values({
        workspaceId: fx.workspaceId,
        candidateId: held.candidateId,
        jobId: second.jobId,
        currentStageId: second.stages.screening!.id,
      })
      .returning({ id: applications.id });
    const noticeAt = new Date(Date.now() + 3 * 3_600_000);
    await db.update(applications).set({ status: "rejected" }).where(eq(applications.id, held.applicationId));
    await db.insert(activityEvents).values({
      workspaceId: fx.workspaceId,
      entityType: "application",
      entityId: held.applicationId,
      type: "application.rejected",
      metadata: {
        candidateNoticeAt: noticeAt.toISOString(),
        emailEventId: randomUUID(),
        previousUpdatedAt: new Date().toISOString(),
      },
    });

    const message = (
      purpose: "automation" | "system" | "interview" | "bulk",
      applicationId: string | null,
    ): DecideInput => ({
      workspaceId: fx.workspaceId,
      actorUserId: null,
      surface: "automation",
      event: {
        kind: "candidate_message",
        applicationId,
        candidateId: held.candidateId,
        purpose,
        transactional: purpose === "interview",
      },
    });
    const [automation, unlinked, sibling, interview, bulk] = await decideMany([
      message("automation", held.applicationId),
      message("system", null),
      message("automation", open!.id),
      message("interview", held.applicationId),
      message("bulk", held.applicationId),
    ]);
    const waits = { send: true, sendAt: noticeAt, holdReason: "delayed_rejection" };
    expect(automation!.candidate).toMatchObject(waits);
    expect(unlinked!.candidate).toMatchObject(waits);
    for (const free of [sibling, interview, bulk]) {
      expect(free!.candidate).toMatchObject({ send: true, sendAt: null });
    }

    expect(await rejectionHold({ applicationId: held.applicationId })).toEqual(noticeAt);
    expect(await rejectionHold({ candidateId: held.candidateId })).toEqual(noticeAt);
    expect(await rejectionHold({ applicationId: open!.id })).toBeNull();
    expect(
      await rejectionHold({ applicationId: held.applicationId, workspaceId: other.workspaceId }),
    ).toBeNull();
  });

  it("tells only active members who may open the record", async () => {
    const { applicationId } = await add();
    const decision = await decide(newApplication(applicationId));
    // applicant is on the team but is not the candidate here.
    expect(byUser(decision.team)).toEqual({
      [ids.owner]: "admin:off",
      [ids.admin]: "admin:off",
      [ids.teammate]: "team:now",
      [ids.scoped]: "team:now",
      [ids.applicant]: "team:now",
    });
    expect(decision.candidate).toBeNull();
    expect((await decide(move(applicationId))).team.map((row) => row.userId).sort()).toEqual(
      decision.team.map((row) => row.userId).sort(),
    );
  });

  it("leaves out the actor and a member who is the candidate", async () => {
    const { applicationId, candidateId } = await add();
    await db
      .update(candidates)
      .set({ email: `Internal-${fx.workspaceId}@example.test` })
      .where(eq(candidates.id, candidateId));
    const { team } = await decide(newApplication(applicationId, { actorUserId: ids.teammate }));
    expect(team.map((row) => row.userId).sort()).toEqual([ids.owner, ids.admin, ids.scoped].sort());
  });

  it("checks named recipients too", async () => {
    const { applicationId } = await add();
    const { team } = await decide({
      ...newApplication(applicationId),
      event: {
        kind: "team",
        type: "mention",
        applicationId,
        recipients: [ids.teammate, ids.outsideScope, ids.noCandidates, ids.suspended, other.userId],
      },
    });
    expect(byUser(team)).toEqual({ [ids.teammate]: "explicit:off" });
  });

  it("sends a reply with no job to the people who triage", async () => {
    const { candidateId } = await add();
    const { team } = await decide({
      ...newApplication(""),
      event: { kind: "team", type: "candidate.reply", candidateId },
    });
    expect(team.map((row) => row.userId).sort()).toEqual([ids.owner, ids.admin].sort());
  });

  it("refuses to store an unregistered notification type", async () => {
    const { applicationId } = await add();
    await expect(
      notify({
        ...newApplication(applicationId),
        notificationType: "made.up",
        dedupeKey: "test:made-up",
        copy: { key: "candidateApplied" },
        href: "/dashboard",
      }),
    ).rejects.toThrow("made.up");
  });

  it("prefers a member's preference to the team default", async () => {
    const { applicationId } = await add();
    overrides.value = {
      teamDefaults: { new_applications: { email: "digest", inApp: false } },
      preferences: new Map([[ids.teammate, { new_applications: { email: "off", inApp: true } }]]),
    };
    const { team } = await decide(newApplication(applicationId));
    const of = (userId: string) => team.find((row) => row.userId === userId);
    expect(of(ids.teammate)).toMatchObject({ inApp: true, email: { mode: "off" } });
    expect(of(ids.scoped)).toMatchObject({ inApp: false, email: { mode: "digest" } });
  });

  it("answers nothing about another workspace's records", async () => {
    const { applicationId } = await add();
    const foreign = await decide(move(applicationId, {}, other.workspaceId));
    expect(foreign).toMatchObject({
      candidate: { send: false, reason: "not_applicable", portal: false },
      team: [],
    });
    expect((await decide({ ...newApplication(applicationId), workspaceId: other.workspaceId })).team).toEqual([]);
    await expect(
      decideMany([move(applicationId), move(applicationId, {}, other.workspaceId)]),
    ).rejects.toThrow();
  });

  it("asks the same number of queries for thirty moves as for one", async () => {
    const added: Awaited<ReturnType<typeof add>>[] = [];
    for (let index = 0; index < 30; index++) added.push(await add());
    let queries = 0;
    const counting = new Proxy(db, {
      get(target, property) {
        const value = Reflect.get(target, property) as unknown;
        if (typeof value !== "function") return value;
        if (property === "select" || property === "selectDistinct" || property === "execute") {
          return (...args: unknown[]) => {
            queries++;
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        }
        return value.bind(target);
      },
    });
    const count = async (size: number) => {
      queries = 0;
      const results = await decideMany(
        added.slice(0, size).map((item) => move(item.applicationId)),
        counting,
      );
      expect(results.every((result) => result.candidate?.send && result.team.length > 0)).toBe(true);
      return queries;
    };
    const one = await count(1);
    expect(await count(30)).toBe(one);
    // Seven for the candidate (two read the stored rule), seven for the team, six
    // for its four non-owner roles.
    expect(one).toBeLessThanOrEqual(20);
  });

  it("writes nothing when only deciding", async () => {
    const { applicationId } = await add();
    const total = async () =>
      (await Promise.all(
        [notifications, emailOutbox, candidatePortalNotifications, activityEvents].map((table) =>
          db.$count(table, eq(table.workspaceId, fx.workspaceId)),
        ),
      )).join();
    const before = await total();
    await decide(move(applicationId));
    await decide(newApplication(applicationId));
    expect(await total()).toBe(before);
  });

  it("delivers once however often and concurrently it is told", async () => {
    const { applicationId } = await add();
    const dedupeKey = `test:${randomUUID()}`;
    const input = {
      ...move(applicationId),
      dedupeKey,
      copy: { key: "candidateMovedStage", values: { candidateName: "Fixture" } },
      href: "/dashboard/candidates/x",
      candidateEmail: {
        kind: "pipeline.stage",
        payload: (to: { email: string }) => ({ candidateEmail: to.email, applicationId }),
      },
      teamEmail: {
        kind: "application.received.recruiter",
        payload: (to: { email: string }) => ({ recipientEmail: to.email }),
      },
    };
    // Progress mail is off by default; one member asks for it.
    overrides.value = {
      preferences: new Map([[ids.teammate, { stage_outcome: { email: "now" } }]]),
    };
    const results = await Promise.all(Array.from({ length: 5 }, () => notify(input)));

    const rows = await db.select().from(notifications).where(eq(notifications.dedupeKey, dedupeKey));
    expect(rows.map((row) => row.userId).sort()).toEqual(results[0]!.team.map((row) => row.userId).sort());
    expect(rows[0]).toMatchObject({ type: "application.stage_changed", title: "Fixture moved stage" });
    const queued = (await db.select().from(emailOutbox).where(eq(emailOutbox.workspaceId, fx.workspaceId)))
      .filter((row) => row.dedupeKey.startsWith(dedupeKey))
      .map((row) => row.dedupeKey)
      .sort();
    expect(queued).toEqual([dedupeKey, `${dedupeKey}:${ids.teammate}`].sort());
  });

  it("queues nothing for a candidate the rule keeps quiet", async () => {
    const { applicationId } = await add();
    const dedupeKey = `test:${randomUUID()}`;
    overrides.value = { stageEmailPolicy: "never" };
    await notify({
      ...move(applicationId, { choice: "send" }),
      dedupeKey,
      copy: { key: "candidateMovedStage", values: { candidateName: "Fixture" } },
      href: "/dashboard",
      candidateEmail: { kind: "pipeline.stage", payload: () => ({}) },
    });
    expect(await db.$count(emailOutbox, eq(emailOutbox.dedupeKey, dedupeKey))).toBe(0);
  });
});
