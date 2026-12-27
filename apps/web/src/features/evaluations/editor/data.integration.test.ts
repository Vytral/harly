import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner", ai: true }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/features/workspaces/context", () => {
  const context = async () => ({
    organization: { id: ctx.workspaceId, name: "Editor", slug: "editor" },
    user: { id: ctx.userId, email: `${ctx.userId}@example.test`, name: ctx.userId, image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  });
  return { getWorkspaceContext: vi.fn(context), getWorkspaceContextOrNull: vi.fn(context) };
});
vi.mock("@/lib/ai/config", async () => {
  const fixture = await import("@/test-support/evaluation-fixture");
  return {
    getWorkspaceAiConfig: async (workspaceId: string) =>
      ctx.ai ? { ...fixture.FAKE_AI_CONFIG, healthWorkspaceId: workspaceId } : null,
  };
});
vi.mock("@/lib/ai/registry", async () => {
  const fixture = await import("@/test-support/evaluation-fixture");
  return { getModel: () => fixture.fakeLanguageModel() };
});
vi.mock("@/lib/resume/load-resume-text", async () => {
  const { RESUME_TEXT } = await import("@/test-support/evaluation-fixture");
  return { loadResumeDocument: async () => ({ text: RESUME_TEXT, document: null }) };
});

import { activityEvents, aiEvaluations, customRoles, db, member, user } from "@harly/db";

import { PERMISSIONS } from "@/features/workspaces/permissions";
import { createEvaluationFixture, fakeModel, verdictAnswer, RESUME_TEXT } from "@/test-support/evaluation-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

import { saveDraft } from "../criteria";
import {
  copyableCriteria,
  getModelInput,
  getPublishReview,
  listCopySources,
  listPreviewApplications,
  previewEvaluation,
} from "./data";

describe.skipIf(!runPipelineIntegration)("criteria editor data", () => {
  let fx: Awaited<ReturnType<typeof createEvaluationFixture>>;
  let other: Awaited<ReturnType<typeof createEvaluationFixture>>;
  let applicationId = "";
  const tag = randomUUID().slice(0, 8);
  const roles = {
    viewer: PERMISSIONS.filter((p) => p !== "jobs:edit"),
    blind: PERMISSIONS.filter((p) => p !== "candidates:view"),
  };
  const actAs = (userId: string, roleKey: string, workspaceId = fx.workspaceId) =>
    Object.assign(ctx, { userId, roleKey, workspaceId });
  const rows = () => db.select().from(aiEvaluations).where(eq(aiEvaluations.jobId, fx.jobId));

  beforeAll(async () => {
    fx = await createEvaluationFixture();
    other = await createEvaluationFixture();
    for (const [userId, role, workspaceId] of [
      [fx.userId, "owner", fx.workspaceId],
      [other.userId, "owner", other.workspaceId],
      ...Object.keys(roles).map((role) => [`${role}-${tag}`, `${role}-${tag}`, fx.workspaceId]),
    ] as Array<[string, string, string]>) {
      await db
        .insert(user)
        .values({ id: userId, name: userId, email: `${userId}-${tag}@example.test`, createdAt: new Date(), updatedAt: new Date() })
        .onConflictDoNothing();
      await db.insert(member).values({ id: `member-${userId}-${workspaceId}`, organizationId: workspaceId, userId, role, createdAt: new Date() });
    }
    for (const [key, permissions] of Object.entries(roles)) {
      await db.insert(customRoles).values({ workspaceId: fx.workspaceId, key: `${key}-${tag}`, name: key, permissions });
    }
    applicationId = (await fx.addCandidate()).applicationId;
    actAs(fx.userId, "owner");
    await saveDraft(
      fx.jobId,
      [{ label: "Python", type: "skill", importance: "required", weight: 50, aliases: [], description: "Services in production" }],
      null,
    );
  });
  beforeEach(() => {
    fakeModel.reset();
    ctx.ai = true;
    actAs(fx.userId, "owner");
  });
  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
    for (const role of Object.keys(roles)) await db.delete(user).where(eq(user.id, `${role}-${tag}`));
  });

  it("previews the draft with rules and with the model, storing nothing", async () => {
    fakeModel.respond = verdictAnswer({
      python: { status: "met", quote: "Built Python services handling payments", source: "resume" },
    });
    const before = await db.select().from(activityEvents).where(eq(activityEvents.workspaceId, fx.workspaceId));
    for (const engine of ["rules", "ai"] as const) {
      for (const target of [{ applicationId }, { sampleText: RESUME_TEXT }]) {
        const result = await previewEvaluation(fx.jobId, target, engine);
        expect(result).toMatchObject({ engine, coverage: 100, aiFellBack: false });
        expect(result.verdicts[0]).toMatchObject({ label: "Python", status: "met" });
        expect(result.verdicts[0]!.quote).toContain("Python");
      }
    }
    expect(await rows()).toEqual([]);
    expect(await db.select().from(activityEvents).where(eq(activityEvents.workspaceId, fx.workspaceId))).toEqual(before);
  });

  it("says why a quote did not count, and falls back when the provider fails", async () => {
    fakeModel.respond = verdictAnswer({ python: { status: "met", quote: "Ran a Python empire", source: "resume" } });
    const invented = await previewEvaluation(fx.jobId, { applicationId }, "ai");
    expect(invented.verdicts[0]).toMatchObject({ quote: null, discarded: { reason: "not_in_material" } });

    fakeModel.respond = () => {
      throw new Error("provider down");
    };
    expect(await previewEvaluation(fx.jobId, { applicationId }, "ai")).toMatchObject({ engine: "rules", aiFellBack: true });

    ctx.ai = false;
    expect(await previewEvaluation(fx.jobId, { applicationId }, "ai")).toMatchObject({ engine: "rules", aiFellBack: false });
  });

  it("shows the request the provider would get", async () => {
    const input = await getModelInput(fx.jobId, { applicationId });
    fakeModel.respond = verdictAnswer({});
    await previewEvaluation(fx.jobId, { applicationId }, "ai");
    const unmarked = (text: string) => text.replace(/(<<<\/?[A-Z]+) [0-9a-f]+>>>/g, "$1>>>");
    expect(input.prompts.map((prompt) => unmarked(`${input.instructions}\n${prompt}`))).toEqual(fakeModel.prompts.map(unmarked));
    expect(input).toMatchObject({ aiConfigured: true, anonymized: false });
    expect(input.prompts[0]).toContain("Services in production");
  });

  it("refuses members without the permission, and other workspaces", async () => {
    const sample = { sampleText: "text" };
    actAs(`viewer-${tag}`, `viewer-${tag}`);
    await expect(previewEvaluation(fx.jobId, sample, "rules")).rejects.toThrow();
    await expect(listPreviewApplications(fx.jobId)).rejects.toThrow();
    await expect(listCopySources(fx.jobId)).rejects.toThrow();
    await expect(copyableCriteria(fx.jobId, fx.jobId)).rejects.toThrow();

    actAs(`blind-${tag}`, `blind-${tag}`);
    await expect(previewEvaluation(fx.jobId, { applicationId }, "rules")).rejects.toThrow();
    await expect(getModelInput(fx.jobId, { applicationId })).rejects.toThrow();
    await expect(listPreviewApplications(fx.jobId)).rejects.toThrow();
    // A made-up application needs no access to candidates.
    expect((await previewEvaluation(fx.jobId, sample, "rules")).verdicts).toHaveLength(1);

    actAs(other.userId, "owner", other.workspaceId);
    for (const work of [
      () => previewEvaluation(fx.jobId, sample, "rules"),
      () => previewEvaluation(other.jobId, { applicationId }, "rules"),
      () => listPreviewApplications(fx.jobId),
      () => getModelInput(fx.jobId, sample),
      () => getModelInput(other.jobId, { applicationId }),
      () => copyableCriteria(other.jobId, fx.jobId),
      () => getPublishReview(fx.jobId),
    ]) {
      await expect(work()).rejects.toThrow();
    }
  });

  it("lists a mix of past applications for preview", async () => {
    expect(await listPreviewApplications(fx.jobId)).toMatchObject([{ applicationId, status: "active", score: null }]);
  });
});
