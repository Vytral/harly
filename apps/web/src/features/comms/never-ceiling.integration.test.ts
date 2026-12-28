/**
 * "Never send" is a ceiling: nothing below a workspace (or a job) that never
 * sends can send, from any surface, including what was already waiting.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { generateApiKey } from "@harly/api";
import {
  apiKeys,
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
/** Runs while delivery is writing an email, after it decided the email is still true. */
const whileWriting = vi.hoisted(() => ({ run: null as null | (() => Promise<void>) }));

vi.mock("@/features/email-templates/data", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/email-templates/data")>();
  return {
    ...actual,
    renderActiveEmailTemplate: async (...args: Parameters<typeof actual.renderActiveEmailTemplate>) => {
      await whileWriting.run?.();
      return actual.renderActiveEmailTemplate(...args);
    },
  };
});
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => undefined,
}));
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

import * as jobPolicyRoute from "@/app/api/v1/jobs/[id]/email-policy/route";
import * as stagePolicyRoute from "@/app/api/v1/jobs/[id]/stages/[stageId]/email-policy/route";
import { moveApplicationStageForApi, rejectApplicationForApi } from "@/features/applications/service";
import { updateJobStageAction } from "@/features/pipeline/stage-actions";
import { processEmailOutbox } from "@/lib/email/outbox-processor";
import { jobsTools } from "@/lib/mcp/tools/jobs";

import { decideMany, type DecideInput } from "./decide";
import { saveJobStageEmailRuleAction } from "./email-rules-actions";
import type { CandidateChoice, StageEmailSetting, Surface } from "./policy";

type Rule = StageEmailSetting | null;
const RULES: Rule[] = [null, "automatic", "ask", "never"];
const CHOICES: CandidateChoice[] = ["default", "send", "skip"];
const SURFACES: Surface[] = ["dashboard", "api", "mcp", "automation", "ai_chat"];

/** Written from the decision, not from the code: what each combination must do. */
function expected(workspace: Rule, job: Rule, stage: Rule, choice: CandidateChoice, surface: Surface) {
  const mode = workspace === "never" || job === "never" ? "never" : (stage ?? job ?? workspace ?? "legacy");
  if (choice === "skip" || mode === "never") return { mode, send: false };
  if (choice === "send") return { mode, send: true };
  const send =
    mode !== "ask" && surface !== "ai_chat" && (mode === "automatic" || surface !== "dashboard");
  return { mode, send };
}

describe.skipIf(!runPipelineIntegration)("never send is a ceiling", () => {
  let fx: PipelineFixture;
  let key = "";

  beforeAll(async () => {
    fx = await createPipelineFixture();
    await db.insert(member).values({
      id: `m-${fx.userId}`,
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "owner",
      createdAt: new Date(),
    });
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = fx.userId;
    const generated = generateApiKey({ type: "secret", environment: "test" });
    await db.insert(apiKeys).values({
      workspaceId: fx.workspaceId,
      name: "ceiling",
      type: "secret",
      environment: "test",
      prefix: generated.prefix,
      last4: generated.last4,
      hashedKey: generated.hashedKey,
      scopes: ["jobs:read", "jobs:write", "stages:write"],
      createdById: fx.userId,
    });
    key = generated.raw;
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  async function workspaceRule(policy: Rule) {
    const set = { stageEmailPolicy: policy, stageEmailDelayMinutes: 10 };
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, ...set })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set });
  }
  const jobRule = (jobId: string, rule: Rule) =>
    db.update(jobs).set({ stageEmailMode: rule }).where(eq(jobs.id, jobId));
  const stageRule = (stageId: string, rule: Rule) =>
    db.update(jobStages).set({ emailMode: rule }).where(eq(jobStages.id, stageId));

  beforeEach(async () => {
    whileWriting.run = null;
    provider.send.mockReset();
    provider.send.mockResolvedValue({ id: "synthetic" });
    await workspaceRule(null);
  });

  async function fresh() {
    const job = await fx.addJob();
    const added = await fx.addApplication({ jobId: job.jobId, stageId: job.stages.applied!.id });
    return { ...added, jobId: job.jobId, stages: job.stages };
  }

  it("holds for every workspace, job and stage rule, choice and surface", async () => {
    const cases: Array<{ jobRule: Rule; stageRule: Rule; input: Omit<DecideInput, "surface" | "choice"> }> = [];
    for (const job of RULES) {
      for (const stage of RULES) {
        const app = await fresh();
        await jobRule(app.jobId, job);
        await stageRule(app.stages.screening!.id, stage);
        cases.push({
          jobRule: job,
          stageRule: stage,
          input: {
            workspaceId: fx.workspaceId,
            actorUserId: fx.userId,
            event: {
              kind: "stage_move",
              applicationId: app.applicationId,
              fromStageId: app.stages.applied!.id,
              toStageId: app.stages.screening!.id,
            },
          },
        });
      }
    }
    for (const workspace of RULES) {
      await workspaceRule(workspace);
      for (const surface of SURFACES) {
        for (const choice of CHOICES) {
          const decisions = await decideMany(
            cases.map((item) => ({ ...item.input, surface, choice })),
            db,
            { team: false },
          );
          expect(
            decisions.map((decision) => ({ mode: decision.mode, send: decision.candidate!.send })),
            `workspace ${workspace}, ${surface}, ${choice}`,
          ).toEqual(cases.map((item) => expected(workspace, item.jobRule, item.stageRule, choice, surface)));
        }
      }
    }
  });

  const rows = (applicationId: string) =>
    db
      .select()
      .from(emailOutbox)
      .where(
        and(
          eq(emailOutbox.workspaceId, fx.workspaceId),
          sql`${emailOutbox.payload}->>'applicationId' = ${applicationId}`,
        ),
      )
      .orderBy(emailOutbox.kind);

  /** A stage update waiting out its delay, under an automatic rule on the stage. */
  async function waiting() {
    const app = await fresh();
    await stageRule(app.stages.screening!.id, "automatic");
    await moveApplicationStageForApi({
      workspaceId: fx.workspaceId,
      applicationId: app.applicationId,
      toStageId: app.stages.screening!.id,
      actor: allowAllActor(fx.userId),
    });
    const [row] = await rows(app.applicationId);
    expect(row!.status).toBe("pending");
    return { ...app, rowId: row!.id };
  }

  async function deliver(rowId: string) {
    await db.update(emailOutbox).set({ sendAt: new Date(0) }).where(eq(emailOutbox.id, rowId));
    await processEmailOutbox({ ids: [rowId], workspaceId: fx.workspaceId });
    const [row] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, rowId));
    return row!;
  }

  it.each(["workspace", "job", "stage"] as const)(
    "does not send what was waiting when the %s turns never on",
    async (level) => {
      const app = await waiting();
      if (level === "workspace") await workspaceRule("never");
      else if (level === "job") await jobRule(app.jobId, "never");
      else await stageRule(app.stages.screening!.id, "never");

      expect((await deliver(app.rowId)).status).toBe("cancelled");
      expect(provider.send).not.toHaveBeenCalled();
    },
  );

  it.each([null, "ask", "automatic"] as const)("still sends it under %s", async (rule) => {
    const app = await waiting();
    await workspaceRule(rule);
    expect((await deliver(app.rowId)).status).toBe("sent");
    expect(provider.send).toHaveBeenCalledTimes(1);
  });

  it("does not send when never is turned on while the email is being written", async () => {
    const app = await waiting();
    whileWriting.run = () => workspaceRule("never");

    expect((await deliver(app.rowId)).status).toBe("cancelled");
    expect(provider.send).not.toHaveBeenCalled();
  });

  it("treats a held rejection like any other application, and leaves its email alone", async () => {
    const held = await waiting();
    const plain = await waiting();
    await rejectApplicationForApi({
      workspaceId: fx.workspaceId,
      applicationId: held.applicationId,
      actor: allowAllActor(fx.userId),
      rejection: { emailDelayHours: 24 },
    });
    // The rejection replaced the scheduled update; queue it again as a retry would find it.
    await db
      .update(emailOutbox)
      .set({ status: "pending", lastError: null })
      .where(eq(emailOutbox.id, held.rowId));
    await workspaceRule("never");

    const outcomes = [await deliver(held.rowId), await deliver(plain.rowId)];
    expect(outcomes.map((row) => [row.status, row.lastError])).toEqual([
      [outcomes[1]!.status, outcomes[1]!.lastError],
      ["cancelled", expect.stringContaining("never send")],
    ]);
    const rejection = (await rows(held.applicationId)).find((row) => row.kind === "pipeline.rejected");
    expect(rejection!.status).toBe("pending");
    expect(provider.send).not.toHaveBeenCalled();
  });

  async function call(handler: (request: Request, context?: unknown) => Promise<Response>, path: string, params: Record<string, string>, body?: unknown) {
    const response = await handler(
      new Request(`https://example.test${path}`, {
        method: body === undefined ? "GET" : "PATCH",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      { params: Promise.resolve(params) },
    );
    return { status: response.status, body: await response.json() };
  }

  it("refuses a looser rule everywhere, and keeps a stored one without effect", async () => {
    const app = await fresh();
    const stageId = app.stages.screening!.id;
    await jobRule(app.jobId, "automatic");
    await stageRule(stageId, "ask");
    await workspaceRule("never");
    const jobPath = `/api/v1/jobs/${app.jobId}/email-policy`;
    const stagePath = `/api/v1/jobs/${app.jobId}/stages/${stageId}/email-policy`;

    for (const rule of ["automatic", "ask"]) {
      for (const response of [
        await call(jobPolicyRoute.PATCH, jobPath, { id: app.jobId }, { rule }),
        await call(stagePolicyRoute.PATCH, stagePath, { id: app.jobId, stageId }, { rule }),
      ]) {
        expect(response.status).toBe(422);
        expect(response.body.error.details).toMatchObject({
          code: "stage_email_rule_not_allowed",
          rule: "never",
          source: "workspace",
        });
      }
    }
    const tool = jobsTools.find((found) => found.name === "jobs_set_email_policy")!;
    await expect(
      tool.run(tool.input.parse({ jobId: app.jobId, stageId, rule: "automatic" }), {
        workspaceId: fx.workspaceId,
        userId: fx.userId,
      } as never),
    ).rejects.toThrow(/^stage_email_rule_not_allowed: .*from the workspace/);
    expect(
      await saveJobStageEmailRuleAction({ jobId: app.jobId, from: "automatic", to: "ask" }),
    ).toMatchObject({ ok: false, rules: { workspace: "never", job: "automatic" } });
    expect(
      await updateJobStageAction({ jobId: app.jobId, stageId, emailMode: { from: "ask", to: "automatic" } }),
    ).toMatchObject({ success: false });

    const read = await call(jobPolicyRoute.GET, jobPath, { id: app.jobId });
    expect(read.body.data).toMatchObject({
      jobRule: "automatic",
      jobRuleInEffect: false,
      effective: { mode: "never", source: "workspace" },
    });
    const stored = (read.body.data.stages as Array<{ stageId: string }>).find((s) => s.stageId === stageId);
    expect(stored).toMatchObject({
      rule: "ask",
      ruleInEffect: false,
      effective: { mode: "never", source: "workspace" },
      emailsByDefault: false,
    });

    // Stricter or inheriting is always allowed; other settings of the stage still save.
    expect((await call(stagePolicyRoute.PATCH, stagePath, { id: app.jobId, stageId }, { rule: "never" })).status).toBe(200);
    expect((await call(stagePolicyRoute.PATCH, stagePath, { id: app.jobId, stageId }, { rule: null })).status).toBe(200);
    expect(await updateJobStageAction({ jobId: app.jobId, stageId, slaDays: 5 })).toMatchObject({ success: true });

    // The stored job rule applies again once the workspace allows it.
    await workspaceRule("ask");
    const after = await call(jobPolicyRoute.GET, jobPath, { id: app.jobId });
    expect(after.body.data).toMatchObject({
      jobRuleInEffect: true,
      effective: { mode: "automatic", source: "job" },
    });
  });

  it("caps the stages of a job that never sends", async () => {
    const app = await fresh();
    const stageId = app.stages.screening!.id;
    await jobRule(app.jobId, "never");
    const response = await call(
      stagePolicyRoute.PATCH,
      `/api/v1/jobs/${app.jobId}/stages/${stageId}/email-policy`,
      { id: app.jobId, stageId },
      { rule: "automatic" },
    );
    expect(response.status).toBe(422);
    expect(response.body.error.details).toMatchObject({ source: "job" });
  });
});
