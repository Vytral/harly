/**
 * Every recipe created from its answers, published with a second approver,
 * tested without effects and then run for real.
 */
import { randomUUID } from "node:crypto";

import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  applications,
  applicationStageHistory,
  cronRuns,
  db,
  documentRequestPackages,
  emailOutbox,
  interviewFeedbackRequests,
  interviewInvitations,
  interviews,
  jobHiringTeam,
  notificationPreferences,
  notifications,
  offers,
  slackDeliveries,
  tasks,
  teamEmailQueue,
  workflowDefinitions,
  workflowRuns,
  workspaceAutomationPolicies,
  workspaceSettings,
} from "@harly/db";

import { getRolePolicy } from "@/features/workspaces/permissions-server";
import type { WorkspaceSearchActor } from "@/features/search/scope";
import { addMember, removeUsers } from "@/test-support/member-fixture";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

import en from "../../../../messages/en.json";
import { RECIPE_IDS, type Answers, type RecipeId } from "./catalog";

// Runs queued by dispatch are picked up here, never in the background.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => {},
}));
vi.mock("@/lib/email/outbox-processor", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email/outbox-processor")>()),
  // Queued, never delivered: no provider in this suite.
  processEmailOutbox: vi.fn(async () => undefined),
}));

import { approveDraft, publishDraft, requestDraftApproval } from "../definition/service";
import { getWorkflow } from "../data";
import { dispatchWorkflowEvent } from "../dispatch";
import { testWorkflow } from "../explain/dry-run";
import { runWorkflowV2 } from "../runtime/worker";
import { scanTimeTriggers } from "../time/scan";
import { createFromRecipe, listRecipes } from "./data";

const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms);
const later = (ms: number) => new Date(Date.now() + ms);

type Target = { applicationId: string; candidateId: string };

type World = {
  fx: PipelineFixture;
  owner: WorkspaceSearchActor;
  reviewer: string;
  /** On the job's hiring team. */
  teammate: string;
  interviewTypeId: string;
  application: (stage?: "screening" | "interview" | "offer") => Promise<Target>;
  interview: (target: Target, status: "completed" | "no_show" | "scheduled") => Promise<string>;
  /** The same `id` is the same event delivered again. */
  emit: (event: Parameters<typeof dispatchWorkflowEvent>[1], target: Target, extra?: Record<string, unknown>, id?: string) => Promise<void>;
};

type Scenario = {
  answers: (world: World) => Answers;
  /** Makes it happen; called twice by the caller to prove it acts once. */
  happen: (world: World) => Promise<{ target: Target; again: () => Promise<void> }>;
  effect: (world: World, target: Target) => Promise<number>;
};

const notices = async (world: World, target: Target) =>
  (
    await db
      .select({ href: notifications.href })
      .from(notifications)
      .where(and(eq(notifications.userId, world.teammate), eq(notifications.type, "automation.team_notice")))
  ).filter((row) => row.href?.includes(target.candidateId)).length;

/** A time trigger: seed the record, then let the scheduler find it. */
function onSchedule(seed: (world: World, target: Target) => Promise<void>): Scenario["happen"] {
  return async (world) => {
    const target = await world.application("screening");
    await seed(world, target);
    const scan = async () => {
      await db.execute(
        sql`update workflow_definitions set next_scan_at = now() - interval '1 day' where workspace_id = ${world.fx.workspaceId} and next_scan_at is not null`,
      );
      await scanTimeTriggers({ budgetMs: 60_000 });
    };
    await scan();
    return { target, again: scan };
  };
}

function onEvent(
  event: Parameters<typeof dispatchWorkflowEvent>[1],
  prepare: (world: World) => Promise<{ target: Target; extra?: Record<string, unknown> }>,
): Scenario["happen"] {
  return async (world) => {
    const { target, extra } = await prepare(world);
    const id = randomUUID();
    await world.emit(event, target, extra, id);
    return { target, again: () => world.emit(event, target, extra, id) };
  };
}

const teamNotice = (happen: Scenario["happen"], answers: Answers = { who: "job_team" }): Scenario => ({
  answers: () => answers,
  happen,
  effect: notices,
});

const SCENARIOS: Record<RecipeId, Scenario> = {
  assignApplications: {
    answers: (world) => ({ pool: "members", members: [world.teammate] }),
    happen: onEvent("application.created", async (world) => ({ target: await world.application() })),
    effect: async (world, target) =>
      (
        await db
          .select({ id: applications.id })
          .from(applications)
          .where(and(eq(applications.id, target.applicationId), eq(applications.ownerId, world.teammate)))
      ).length,
  },
  announceApplications: {
    answers: () => ({}),
    happen: onEvent("application.created", async (world) => ({ target: await world.application() })),
    effect: async (world) =>
      (await db.select({ id: slackDeliveries.id }).from(slackDeliveries).where(eq(slackDeliveries.workspaceId, world.fx.workspaceId)))
        .length,
  },
  idleApplications: teamNotice(
    onSchedule(async (_world, target) => {
      await db
        .update(applicationStageHistory)
        .set({ createdAt: ago(6 * DAY) })
        .where(eq(applicationStageHistory.applicationId, target.applicationId));
      await db.update(applications).set({ createdAt: ago(6 * DAY) }).where(eq(applications.id, target.applicationId));
    }),
    { who: "job_team", days: 5, stageKind: "screening" },
  ),
  schedulingLink: {
    answers: (world) => ({ stageKind: "interview", interviewTypeId: world.interviewTypeId }),
    // A second move to the stage is a second event: "once per stage" must hold.
    happen: async (world) => {
      const target = await world.application("interview");
      const move = () =>
        world.emit("application.stage_changed", target, { toStageId: world.fx.stages.interview!.id, toStageKind: "interview" });
      await move();
      return { target, again: move };
    },
    effect: async (_world, target) =>
      (
        await db
          .select({ id: interviewInvitations.id })
          .from(interviewInvitations)
          .where(eq(interviewInvitations.applicationId, target.applicationId))
      ).length,
  },
  panelFeedback: {
    answers: () => ({ days: 3 }),
    happen: async (world) => {
      const target = await world.application("interview");
      const interviewId = await world.interview(target, "completed");
      const id = randomUUID();
      const emit = () => world.emit("interview.completed", target, { interviewId }, id);
      await emit();
      return { target, again: emit };
    },
    effect: async (world, target) =>
      (
        await db
          .select({ id: interviewFeedbackRequests.id })
          .from(interviewFeedbackRequests)
          .where(
            and(
              eq(interviewFeedbackRequests.applicationId, target.applicationId),
              eq(interviewFeedbackRequests.userId, world.teammate),
            ),
          )
      ).length,
  },
  overdueFeedback: teamNotice(
    onSchedule(async (world, target) => {
      const interviewId = await world.interview(target, "completed");
      await db.insert(interviewFeedbackRequests).values({
        workspaceId: world.fx.workspaceId,
        interviewId,
        applicationId: target.applicationId,
        userId: world.teammate,
        dueAt: ago(2 * DAY),
        createdAt: ago(5 * DAY),
      });
    }),
    { who: "job_team", days: 1 },
  ),
  noShow: {
    answers: (world) => ({ assigneeId: world.teammate }),
    happen: async (world) => {
      const target = await world.application("interview");
      const interviewId = await world.interview(target, "no_show");
      const id = randomUUID();
      const emit = () => world.emit("interview.no_show", target, { interviewId }, id);
      await emit();
      return { target, again: emit };
    },
    effect: async (world, target) =>
      (
        await db
          .select({ id: tasks.id })
          .from(tasks)
          .where(and(eq(tasks.applicationId, target.applicationId), eq(tasks.ownerId, world.teammate)))
      ).length,
  },
  offerExpiring: teamNotice(
    onSchedule(async (world, target) => {
      await db.insert(offers).values({
        workspaceId: world.fx.workspaceId,
        applicationId: target.applicationId,
        candidateId: target.candidateId,
        jobId: world.fx.jobId,
        title: "Offer",
        status: "sent",
        sentAt: ago(5 * DAY),
        expiresAt: later(DAY),
        createdById: world.owner.userId,
      });
    }),
    { who: "job_team", days: 2 },
  ),
  hireNotice: teamNotice(onEvent("application.hired", async (world) => ({ target: await world.application("offer") }))),
  overdueDocuments: teamNotice(
    onSchedule(async (world, target) => {
      await db.insert(documentRequestPackages).values({
        workspaceId: world.fx.workspaceId,
        applicationId: target.applicationId,
        candidateId: target.candidateId,
        dueAt: ago(2 * DAY),
        createdAt: ago(5 * DAY),
      } as never);
    }),
    { who: "job_team", days: 1 },
  ),
};

it("has a scenario and its words for every recipe", () => {
  expect(Object.keys(SCENARIOS).sort()).toEqual([...RECIPE_IDS].sort());
  for (const id of RECIPE_IDS) {
    expect(en.features.automations.recipes.items[id].sentence).toBeTruthy();
    expect(en.server.automations.recipes.items[id].name).toBeTruthy();
  }
});

describe.skipIf(!runPipelineIntegration)("recipes (database)", () => {
  let world: World;
  let other: PipelineFixture;
  const users: string[] = [];

  beforeAll(async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test_not_a_key");
    vi.stubEnv("EMAIL_FROM", "harly@example.test");
    vi.stubEnv("AI_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    // Chat posts stay queued: nothing leaves this machine.
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("offline"))));
    const fx = await createPipelineFixture();
    other = await createPipelineFixture();
    const ownerId = await addMember(fx.workspaceId, "owner", "recipe-owner");
    const reviewer = await addMember(fx.workspaceId, "owner", "recipe-reviewer");
    const teammate = await addMember(fx.workspaceId, "owner", "recipe-teammate");
    users.push(ownerId, reviewer, teammate);
    await db.insert(jobHiringTeam).values({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId: teammate });
    await db.insert(workspaceAutomationPolicies).values({ workspaceId: fx.workspaceId, maxRunsPerMinute: 10_000, maxExternalActionsPerMinute: 10_000 });
    const policy = await getRolePolicy(fx.workspaceId, "owner");
    const owner: WorkspaceSearchActor = { workspaceId: fx.workspaceId, userId: ownerId, permissions: policy.permissions, scope: policy.scope };

    const application: World["application"] = (stage = "screening") => fx.addApplication({ stageId: fx.stages[stage]!.id });
    world = {
      fx,
      owner,
      reviewer,
      teammate,
      interviewTypeId: "",
      application,
      interview: async (target, status) => {
        const [row] = await db
          .insert(interviews)
          .values({
            workspaceId: fx.workspaceId,
            applicationId: target.applicationId,
            candidateId: target.candidateId,
            jobId: fx.jobId,
            interviewerId: teammate,
            status,
            scheduledAt: ago(2 * DAY),
            createdAt: ago(5 * DAY),
          })
          .returning({ id: interviews.id });
        return row!.id;
      },
      emit: async (event, target, extra = {}, id = randomUUID()) => {
        await dispatchWorkflowEvent(
          fx.workspaceId,
          event,
          {
            application: { id: target.applicationId, candidateId: target.candidateId, jobId: fx.jobId },
            applicationId: target.applicationId,
            candidateId: target.candidateId,
            jobId: fx.jobId,
            ...extra,
          },
          { sourceEventId: id },
        );
      },
    };
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    if (world) {
      await db.delete(workflowRuns).where(eq(workflowRuns.workspaceId, world.fx.workspaceId));
      await world.fx.cleanup();
    }
    await other?.cleanup();
    await removeUsers(users);
  });

  const runsOf = (workflowId: string) =>
    db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, workflowId)).orderBy(desc(workflowRuns.createdAt));

  async function drain(workflowId: string) {
    for (const run of await runsOf(workflowId)) {
      if (run.logicalStatus === "queued") await runWorkflowV2(run.id);
    }
    await vi.waitFor(async () => {
      for (const run of await runsOf(workflowId)) expect(run.logicalStatus).not.toBe("running");
    });
  }

  async function publish(id: string) {
    const current = await getWorkflow({ workspaceId: world.fx.workspaceId, id });
    const args = { workspaceId: world.fx.workspaceId, id, expectedRevision: current.draftRevision };
    await requestDraftApproval({ ...args, requesterId: world.owner.userId });
    await approveDraft({ ...args, approverId: world.reviewer });
    await publishDraft({ ...args, publisherId: world.owner.userId });
    // What the seeded records say happened in the past happened while it listened.
    await db
      .update(workflowDefinitions)
      .set({ publishedAt: ago(30 * DAY), timeActivatedAt: ago(30 * DAY) })
      .where(eq(workflowDefinitions.id, id));
  }

  const availability = async (id: RecipeId) =>
    (await listRecipes(world.owner)).recipes.find((recipe) => recipe.id === id)!.missing;

  it("says what is missing instead of failing at the end", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    expect(await availability("schedulingLink")).toEqual(["email", "interviewType"]);
    expect(await availability("announceApplications")).toEqual(["chat"]);
    await expect(createFromRecipe(world.owner, "announceApplications", {})).rejects.toMatchObject({ code: "unprocessable" });
    vi.stubEnv("RESEND_API_KEY", "re_test_not_a_key");

    const limited = { ...world.owner, permissions: ["automations:manage" as const] };
    const missing = (await listRecipes(limited)).recipes;
    expect(missing.find((recipe) => recipe.id === "hireNotice")!.missing).toEqual(["permission"]);
    await expect(createFromRecipe(limited, "hireNotice", {})).rejects.toMatchObject({ code: "unprocessable" });
    await expect(listRecipes({ ...world.owner, permissions: [] })).rejects.toMatchObject({ code: "forbidden" });
    await expect(createFromRecipe({ ...world.owner, permissions: [] }, "hireNotice", {})).rejects.toMatchObject({ code: "forbidden" });
  });

  it("sets up what the other recipes need", async () => {
    const { encryptSecret } = await import("@/lib/crypto");
    const token = encryptSecret("xoxb-test-not-a-token");
    const slack = {
      slackEnabled: true,
      slackChannelId: "C0TEST",
      slackBotTokenCiphertext: token.ciphertext,
      slackBotTokenIv: token.iv,
      slackBotTokenTag: token.tag,
      // "Never send" limits stage emails; no recipe may send one.
      stageEmailPolicy: "never" as const,
    };
    await db
      .insert(workspaceSettings)
      .values({ organizationId: world.fx.workspaceId, ...slack })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: slack });
    const { saveTemplate } = await import("@/features/scheduling/templates");
    world.interviewTypeId = (
      await saveTemplate(
        { workspaceId: world.fx.workspaceId, actorUserId: world.owner.userId },
        {
          name: "Recipe interview",
          rules: { v: 1, type: "technical", mode: "video", durationMins: 30, minNoticeMins: 60, horizonDays: 7, groups: [{ mode: "all", userIds: [world.teammate] }] },
        },
      )
    ).id;
    // With a scheduler running, what is due in quiet hours is held for it.
    await db.insert(cronRuns).values({ job: "email-outbox", runId: randomUUID(), status: "succeeded", durationMs: 1 });
    // The teammate is asleep all day: notices wait, nothing is lost.
    await db.insert(notificationPreferences).values({ workspaceId: world.fx.workspaceId, userId: world.teammate, quietStart: 0, quietEnd: 1439, timezone: "UTC", categories: { mentions: { email: "now" } } });
    for (const id of RECIPE_IDS) expect(await availability(id), id).toEqual([]);
  });

  it("refuses a record of another workspace and an unanswered question", async () => {
    await expect(createFromRecipe(world.owner, "hireNotice", { jobId: other.jobId })).rejects.toMatchObject({ code: "unprocessable" });
    await expect(createFromRecipe(world.owner, "schedulingLink", {})).rejects.toMatchObject({ code: "unprocessable" });
    await expect(createFromRecipe(world.owner, "hireNotice", { who: "members" })).rejects.toMatchObject({ code: "unprocessable" });
  });

  it.each(RECIPE_IDS)("%s publishes, tests without effects and runs once", async (id) => {
    const scenario = SCENARIOS[id];
    const created = await createFromRecipe(world.owner, id, { jobId: world.fx.jobId, ...scenario.answers(world) });
    expect(created.incompleteStepIds).toEqual([]);
    const draft = await getWorkflow({ workspaceId: world.fx.workspaceId, id: created.id });
    expect(draft).toMatchObject({ status: "draft", enabled: false });

    await world.application("interview");
    const tasksBefore = await db.$count(tasks, eq(tasks.workspaceId, world.fx.workspaceId));
    const emailsBefore = await db.$count(emailOutbox, eq(emailOutbox.workspaceId, world.fx.workspaceId));
    const tested = await testWorkflow(world.owner, {
      workflowId: created.id,
      definition: { kind: "draft", graph: draft.graph },
      subject: { kind: "candidate" },
    });
    expect(tested.errors).toEqual([]);
    expect(tested.terminal).not.toBe("invalid");
    expect(await db.$count(tasks, eq(tasks.workspaceId, world.fx.workspaceId))).toBe(tasksBefore);
    expect(await db.$count(emailOutbox, eq(emailOutbox.workspaceId, world.fx.workspaceId))).toBe(emailsBefore);

    await publish(created.id);
    const { target, again } = await scenario.happen(world);
    await drain(created.id);
    const runs = await runsOf(created.id);
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.map((run) => [run.logicalStatus, run.error])).toEqual(runs.map(() => ["succeeded", null]));
    expect(await scenario.effect(world, target)).toBe(1);

    await again();
    await drain(created.id);
    expect(await scenario.effect(world, target)).toBe(1);
    // Only one recipe of each listens at a time.
    await db.update(workflowDefinitions).set({ enabled: false, status: "paused" }).where(eq(workflowDefinitions.id, created.id));
  });

  it("sends candidates nothing but the booking link, and no stage email", async () => {
    const toCandidates = await db
      .select({ kind: emailOutbox.kind })
      .from(emailOutbox)
      .where(and(eq(emailOutbox.workspaceId, world.fx.workspaceId), sql`${emailOutbox.payload} ? 'candidateEmail'`));
    expect(new Set(toCandidates.map((row) => row.kind))).toEqual(new Set(["interview.invitation"]));
  });

  it("holds the team's email for the teammate's quiet hours", async () => {
    const waiting = await db
      .select({ notBefore: teamEmailQueue.dueAt })
      .from(teamEmailQueue)
      .where(and(eq(teamEmailQueue.workspaceId, world.fx.workspaceId), eq(teamEmailQueue.userId, world.teammate)));
    expect(waiting.length).toBeGreaterThan(0);
    expect(waiting.filter((row) => row.notBefore <= new Date())).toEqual([]);
  });

  it("holds the booking link while a rejection is held", async () => {
    const created = await createFromRecipe(world.owner, "schedulingLink", { interviewTypeId: world.interviewTypeId });
    await publish(created.id);
    const { transitionApplications } = await import("@/features/applications/transitions");
    const { allowAllActor } = await import("@/test-support/transition-actor");
    const target = await world.application("interview");
    await transitionApplications({
      workspaceId: world.fx.workspaceId,
      actor: allowAllActor(world.owner.userId),
      applicationIds: [target.applicationId],
      transition: { kind: "reject", rejection: { reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours: 24 } },
    } as never);
    await world.emit("application.stage_changed", target, { toStageId: world.fx.stages.interview!.id, toStageKind: "interview" });
    await drain(created.id);
    const [run] = await runsOf(created.id);
    expect(run!.error).toBe("WAITING_FOR_REJECTION_NOTICE");
    expect(
      await db.$count(interviewInvitations, inArray(interviewInvitations.applicationId, [target.applicationId])),
    ).toBe(0);
  });

});
