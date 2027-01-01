/**
 * Who may change the stage-email rules, what a save writes, and that `never`
 * holds on every entry point. Real permission checks; only the session is faked.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import {
  applications,
  auditLogs,
  customRoles,
  db,
  emailOutbox,
  emailTemplates,
  jobHiringTeam,
  jobs,
  jobStages,
  member,
  user,
  workspaceSettings,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", role: "owner" }));
const session = () => ({
  organization: { id: ctx.workspaceId, name: "Acme Test", slug: "acme" },
  user: { id: ctx.userId, email: "actor@example.test", name: "Actor" },
  role: ctx.role,
  roleKey: ctx.role,
});

vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: async () => session(),
  getWorkspaceContextOrNull: async () => session(),
}));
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
  sendWorkspaceEmail: vi.fn(async () => ({ messageId: "sent@example.test" })),
}));

import { moveApplicationStageForApi } from "@/features/applications/service";
import { duplicateJob } from "@/features/jobs/duplicate";
import { updateJobStageAction } from "@/features/pipeline/stage-actions";
import { saveReviewHoldAction } from "@/features/review-session/hold-actions";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { candidatesTools } from "@/lib/mcp/tools/candidates";
import { allowAllActor } from "@/test-support/transition-actor";

import { decide } from "./decide";
import { getCandidateEmailSettings, listStageEmailOverrides } from "./email-rules";
import {
  loadStageEmailRulesAction,
  previewCandidateEmailAction,
  saveCandidateEmailSettingsAction,
  saveJobStageEmailRuleAction,
} from "./email-rules-actions";

const SCOPED = "scoped-editor";

describe.skipIf(!runPipelineIntegration)("stage email settings (database)", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  let hidden: Awaited<ReturnType<PipelineFixture["addJob"]>>;
  const viewerId = `viewer-${randomUUID().slice(0, 8)}`;
  const scopedId = `scoped-${randomUUID().slice(0, 8)}`;

  const as = (role: "owner" | "viewer" | typeof SCOPED) => {
    ctx.role = role;
    ctx.userId = role === "owner" ? fx.userId : role === "viewer" ? viewerId : scopedId;
  };

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    hidden = await fx.addJob();
    ctx.workspaceId = fx.workspaceId;
    await db.insert(user).values(
      [viewerId, scopedId].map((id) => ({
        id,
        name: id,
        email: `${id}@example.test`,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    );
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: SCOPED,
      name: "Scoped editor",
      permissions: ["jobs:view", "jobs:edit", "settings:edit"],
      scope: { jobAccess: "assigned", departments: [], regions: [] },
    });
    await db.insert(member).values(
      (
        [
          [fx.userId, "owner"],
          [viewerId, "viewer"],
          [scopedId, SCOPED],
        ] as const
      ).map(([userId, role]) => ({
        id: `member-${userId}`,
        organizationId: fx.workspaceId,
        userId,
        role,
        createdAt: new Date(),
      })),
    );
    await db.insert(jobHiringTeam).values({ workspaceId: fx.workspaceId, jobId: fx.jobId, userId: scopedId, role: "recruiter" });
  });

  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
  });

  beforeEach(async () => {
    as("owner");
    await db.delete(workspaceSettings).where(eq(workspaceSettings.organizationId, fx.workspaceId));
    await db.delete(auditLogs).where(eq(auditLogs.workspaceId, fx.workspaceId));
    await db.update(jobs).set({ stageEmailMode: null }).where(eq(jobs.workspaceId, fx.workspaceId));
    await db.update(jobStages).set({ emailMode: null }).where(eq(jobStages.workspaceId, fx.workspaceId));
  });

  const stored = () => getCandidateEmailSettings(fx.workspaceId);
  const audits = (action: string) =>
    db
      .select({ metadata: auditLogs.metadata, resourceId: auditLogs.resourceId })
      .from(auditLogs)
      .where(and(eq(auditLogs.workspaceId, fx.workspaceId), eq(auditLogs.action, action)));
  const stageRule = async (stageId: string) =>
    (await db.select({ rule: jobStages.emailMode }).from(jobStages).where(eq(jobStages.id, stageId)))[0]!.rule;
  const jobRule = async (jobId: string) =>
    (await db.select({ rule: jobs.stageEmailMode }).from(jobs).where(eq(jobs.id, jobId)))[0]!.rule;
  const effective = async (applicationId: string) =>
    (
      await decide({
        workspaceId: fx.workspaceId,
        actorUserId: fx.userId,
        surface: "api",
        event: {
          kind: "stage_move",
          applicationId,
          fromStageId: fx.stages.screening!.id,
          toStageId: fx.stages.interview!.id,
        },
      })
    ).mode;

  it("never writes the policy unless it was the thing changed", async () => {
    const hold = new FormData();
    hold.set("minutes", "5");
    await saveReviewHoldAction(null, hold);
    expect((await stored()).policy).toBeNull();

    const result = await saveCandidateEmailSettingsAction({
      senderMode: { from: null, to: "workspace" },
      senderName: { from: null, to: "  Talent  " },
    });
    expect(result).toEqual({
      ok: true,
      settings: {
        policy: null,
        receivedEmail: null,
        delayMinutes: null,
        senderMode: "workspace",
        senderName: "Talent",
      },
    });
    expect((await stored()).policy).toBeNull();
    expect(await saveCandidateEmailSettingsAction({})).toMatchObject({ ok: true });
    // "As before" cannot be written back.
    expect(
      await saveCandidateEmailSettingsAction({ policy: { from: null, to: null as never } }),
    ).toEqual({ ok: false, error: "invalid" });
  });

  it("saves the rule once, audits it and refuses a save over somebody else's", async () => {
    const first = () => saveCandidateEmailSettingsAction({ policy: { from: null, to: "never" } });
    expect(await first()).toMatchObject({ ok: true, settings: { policy: "never" } });
    // The same click again is not a conflict and leaves one audit entry.
    expect(await first()).toMatchObject({ ok: true });
    expect(await audits("settings.candidate_emails_updated")).toEqual([
      { metadata: { policyFrom: null, policyTo: "never" }, resourceId: null },
    ]);

    const late = await saveCandidateEmailSettingsAction({
      policy: { from: null, to: "automatic" },
      senderMode: { from: null, to: "workspace" },
    });
    expect(late).toMatchObject({ ok: false, error: "conflict", settings: { policy: "never" } });
    expect(await stored()).toMatchObject({ policy: "never", senderMode: null });
  });

  it("lets exactly one of two admins win a race", async () => {
    const results = await Promise.all(
      (["ask", "automatic"] as const).map((to) => saveCandidateEmailSettingsAction({ policy: { from: null, to } })),
    );
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(await audits("settings.candidate_emails_updated")).toHaveLength(1);
  });

  it("refuses the workspace rule and the preview without settings:edit", async () => {
    as("viewer");
    await expect(saveCandidateEmailSettingsAction({ policy: { from: null, to: "never" } })).rejects.toThrow();
    await expect(previewCandidateEmailAction("en")).rejects.toThrow();
    expect((await stored()).policy).toBeNull();
  });

  it("changes job and stage rules only on jobs in scope, and in this workspace", async () => {
    as(SCOPED);
    expect(await saveJobStageEmailRuleAction({ jobId: fx.jobId, from: null, to: "never" })).toMatchObject({ ok: true });
    await expect(saveJobStageEmailRuleAction({ jobId: hidden.jobId, from: null, to: "never" })).rejects.toThrow();
    await expect(loadStageEmailRulesAction(hidden.jobId)).rejects.toThrow();
    expect(
      await updateJobStageAction({
        jobId: hidden.jobId,
        stageId: hidden.stages.interview!.id,
        emailMode: { from: null, to: "automatic" },
      }),
    ).toMatchObject({ success: false });

    as("owner");
    await expect(saveJobStageEmailRuleAction({ jobId: other.jobId, from: null, to: "never" })).rejects.toThrow();
    // A stage of another workspace under one of this workspace's jobs.
    expect(
      await updateJobStageAction({
        jobId: fx.jobId,
        stageId: other.stages.interview!.id,
        emailMode: { from: null, to: "automatic" },
      }),
    ).toMatchObject({ success: false });
    expect(await jobRule(hidden.jobId)).toBeNull();
    expect(await jobRule(other.jobId)).toBeNull();
    expect(await stageRule(hidden.stages.interview!.id)).toBeNull();
    expect(await stageRule(other.stages.interview!.id)).toBeNull();

    // A viewer may not edit jobs at all.
    as("viewer");
    await expect(saveJobStageEmailRuleAction({ jobId: fx.jobId, from: "never", to: "ask" })).rejects.toThrow();
  });

  it("applies stage over job over workspace, with concurrency and audit", async () => {
    const { applicationId } = await fx.addApplication({ stageId: fx.stages.screening!.id });
    await saveCandidateEmailSettingsAction({ policy: { from: null, to: "ask" } });
    expect(await effective(applicationId)).toBe("ask");

    await saveJobStageEmailRuleAction({ jobId: fx.jobId, from: null, to: "automatic" });
    expect(await effective(applicationId)).toBe("automatic");
    expect(await saveJobStageEmailRuleAction({ jobId: fx.jobId, from: null, to: "never" })).toEqual({
      ok: false,
      rules: { workspace: "ask", job: "automatic" },
    });

    const stageId = fx.stages.interview!.id;
    const set = (from: "never" | null, to: "never" | "ask" | null) =>
      updateJobStageAction({ jobId: fx.jobId, stageId, emailMode: { from, to } });
    expect(await set(null, "never")).toMatchObject({ success: true, stage: { emailMode: "never" } });
    expect(await effective(applicationId)).toBe("never");
    expect(await set(null, "ask")).toMatchObject({ success: false });
    expect(await stageRule(stageId)).toBe("never");
    expect(await set("never", null)).toMatchObject({ success: true });
    expect(await effective(applicationId)).toBe("automatic");

    expect((await audits("job.stage_email_rule_updated")).map((row) => row.resourceId).sort()).toEqual(
      [fx.jobId, stageId, stageId].sort(),
    );
  });

  it("lists only visible jobs of this workspace, and no outcome stage", async () => {
    await db.update(jobs).set({ stageEmailMode: "never" }).where(eq(jobs.id, fx.jobId));
    await db.update(jobStages).set({ emailMode: "ask" }).where(eq(jobStages.id, hidden.stages.interview!.id));
    await db.update(jobStages).set({ emailMode: "ask" }).where(eq(jobStages.id, hidden.stages.rejected!.id));
    await db.update(jobs).set({ stageEmailMode: "never" }).where(eq(jobs.id, other.jobId));

    const all = await listStageEmailOverrides(await resolveSearchActor());
    expect(all).toMatchObject({ jobCount: 1, stageCount: 1 });
    expect(all.jobs.map((job) => job.id).sort()).toEqual([fx.jobId, hidden.jobId].sort());

    as(SCOPED);
    const mine = await listStageEmailOverrides(await resolveSearchActor());
    expect(mine.jobs.map((job) => job.id)).toEqual([fx.jobId]);
    expect(mine.stageCount).toBe(0);
    await db.update(jobStages).set({ emailMode: null }).where(eq(jobStages.workspaceId, fx.workspaceId));
  });

  it("keeps a job's rule on its copy", async () => {
    await db.update(jobs).set({ stageEmailMode: "never" }).where(eq(jobs.id, fx.jobId));
    const copy = await duplicateJob({ jobId: fx.jobId, source: "dashboard" });
    expect(copy.ok).toBe(true);
    if (copy.ok) expect(await jobRule(copy.job.id)).toBe("never");
  });

  it("holds never on REST and MCP", async () => {
    await saveCandidateEmailSettingsAction({ policy: { from: null, to: "never" } });
    const outbox = (applicationId: string) =>
      db
        .select({ id: emailOutbox.id })
        .from(emailOutbox)
        .where(and(eq(emailOutbox.workspaceId, fx.workspaceId), sql`${emailOutbox.payload}->>'applicationId' = ${applicationId}`));
    const status = async (applicationId: string) =>
      (await db.select().from(applications).where(eq(applications.id, applicationId)))[0]!;

    const moved = await fx.addApplication({ stageId: fx.stages.screening!.id });
    await expect(
      moveApplicationStageForApi({
        workspaceId: fx.workspaceId,
        applicationId: moved.applicationId,
        actor: allowAllActor(fx.userId),
        toStageId: fx.stages.interview!.id,
        notifyCandidate: true,
      }),
    ).rejects.toMatchObject({ status: 422, details: { code: "stage_emails_disabled" } });

    const tool = (name: string) => candidatesTools.find((entry) => entry.name === name)!;
    const call = (name: string, input: Record<string, unknown>) =>
      tool(name).run(input as never, { workspaceId: fx.workspaceId, userId: fx.userId } as never);

    await call("applications_move_stage", { applicationId: moved.applicationId, stageId: fx.stages.interview!.id });
    await call("applications_bulk_move", { applicationIds: [moved.applicationId], stageId: fx.stages.offer!.id });
    expect((await status(moved.applicationId)).currentStageId).toBe(fx.stages.offer!.id);
    expect(await outbox(moved.applicationId)).toEqual([]);

    const closed = await fx.addApplication({ stageId: fx.stages.rejected!.id, status: "rejected" });
    await expect(
      call("applications_set_status", { applicationIds: [closed.applicationId], status: "active", sendEmail: true }),
    ).rejects.toThrow();
    expect((await status(closed.applicationId)).status).toBe("rejected");
    expect(await outbox(closed.applicationId)).toEqual([]);
  });

  it("previews an invented candidate in their language", async () => {
    await fx.addApplication({ stageId: fx.stages.screening!.id });
    const german = await previewCandidateEmailAction("de");
    expect(german.custom).toBe(false);
    expect(german.defaultSenderName).toBe("Recruiting-Team");
    expect(german.subject).toContain("Produktdesign");
    expect(german.html).toContain("Alex");
    expect(german.html).not.toContain("Fixture job");

    await db.insert(emailTemplates).values({
      workspaceId: fx.workspaceId,
      type: "stage_change",
      name: "Ours",
      subject: "News on {{job_title}} for {{candidate_first_name}}",
      body: "<p>Now: {{stage_name}}</p>",
      isActive: true,
    });
    const custom = await previewCandidateEmailAction("en");
    expect(custom).toMatchObject({ custom: true, subject: "News on Product Designer for Alex" });
    expect(custom.html).toContain("Now: Interview");
    await expect(previewCandidateEmailAction("xx")).rejects.toThrow();
  });
});
