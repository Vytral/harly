import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The career page draft on a real database: what writes it, who may, and that
// every public read keeps showing the published page. The auth context is the
// only fake.

const context = vi.hoisted(() => ({
  organization: { id: "", slug: "" },
  user: { id: "", email: "career-it@example.test" },
  roleKey: "owner",
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: (run: unknown) => run }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => structuredClone(context)),
  getWorkspaceContextOrNull: vi.fn(async () => structuredClone(context)),
}));

import { auditLogs, db, jobs, organization, workspaceSettings } from "@harly/db";

import { findReferencedUploadTokens } from "@/features/candidates/orphan-uploads";
import { getPublicJobApplicationContext } from "@/features/applications/data";
import { getPublicJobDetail } from "@/features/jobs/data";
import { getWorkspaceKnowledge } from "@/lib/ai/agent/workspace-knowledge";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";
import { jobsTools } from "@/lib/mcp/tools/jobs";
import { settingsTools } from "@/lib/mcp/tools/ops/settings";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";
import { addMember, removeUsers } from "@/test-support/member-fixture";
import sitemap from "@/app/sitemap";
import { GET as publicJobs } from "@/app/api/public/v1/jobs/route";
import { GET as publicJob } from "@/app/api/public/v1/jobs/[slug]/route";

import { CAREER_PRESETS, socialPlatforms, type CareerPageConfig } from "./config";
import { getCareerPageData, isRootBoardPublished } from "./data";
import { discardCareerPageDraft, getCareerPageEditorState, publishCareerPage, saveCareerPageDraft } from "./draft";
import { createCareerPreviewPath, getCareerPreviewData } from "./preview";
import { createCareerPreviewToken } from "./preview-token";
import { jobPostingJsonLd, publicBoardMetadata, publicJobMetadata } from "./seo";
import { getCareerSiteLocale } from "./site-locale";

const IMAGE_ID = "0f5b6a52-4c58-4d51-9b0e-3f1a8a6c2d11";

function liveConfig(): CareerPageConfig {
  const config = CAREER_PRESETS.minimal();
  config.hero.headline = "Published headline";
  config.seo.indexable = true;
  return config;
}

/** A draft that would show on every public surface if one of them read it. */
function draftConfig(): CareerPageConfig {
  const config = liveConfig();
  config.language = "es";
  config.hero.headline = "DRAFTCANARY headline";
  config.hero.imageUrl = `/uploads/workspaces/x/images/${IMAGE_ID}/draftcanary.webp`;
  config.seo = { ...config.seo, indexable: false, title: "DRAFTCANARY title", description: "DRAFTCANARY description" };
  config.footer.socials = [{ platform: socialPlatforms[0], url: "https://draftcanary.example.test" }];
  return config;
}

describe.skipIf(!runPipelineIntegration)("career page draft", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  let jobSlug: string;
  const users: string[] = [];

  const actAs = (fixture: PipelineFixture, userId = fixture.userId, roleKey = "owner") => {
    context.organization = { id: fixture.workspaceId, slug: fixture.workspaceId };
    context.user.id = userId;
    context.roleKey = roleKey;
  };
  const row = async (workspaceId = fx.workspaceId) =>
    (await db.select().from(workspaceSettings).where(eq(workspaceSettings.organizationId, workspaceId)))[0];
  const audit = (workspaceId = fx.workspaceId) =>
    db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.workspaceId, workspaceId), eq(auditLogs.resourceType, "career_page")));

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    // The oldest organization is the one served at the site root.
    await db.update(organization).set({ createdAt: new Date(0) }).where(eq(organization.id, fx.workspaceId));
    users.push(await addMember(fx.workspaceId, "owner", "owner"));
    await db.update(organization).set({ name: "Career IT" }).where(eq(organization.id, fx.workspaceId));
    [{ jobSlug }] = await db.select({ jobSlug: jobs.slug }).from(jobs).where(eq(jobs.id, fx.jobId));
  });

  beforeEach(async () => {
    actAs(fx, users[0]);
    for (const workspaceId of [fx.workspaceId, other.workspaceId]) {
      await db.delete(workspaceSettings).where(eq(workspaceSettings.organizationId, workspaceId));
      await db.delete(auditLogs).where(eq(auditLogs.workspaceId, workspaceId));
    }
    await db.insert(workspaceSettings).values({
      organizationId: fx.workspaceId,
      careerPageConfig: { ...liveConfig(), compliance: { marker: "kept" } },
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    });
  });

  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
    await removeUsers(users);
  });

  async function saveDraft(config = draftConfig()) {
    const result = await saveCareerPageDraft(config, (await getCareerPageEditorState()).version);
    if (result.status !== "ok") throw new Error(result.status);
    return result;
  }

  it("starts an existing page with no draft and leaves it as it was", async () => {
    const before = await row();
    const state = await getCareerPageEditorState();
    expect(state).toMatchObject({ hasDraft: false, config: { hero: { headline: "Published headline" } } });
    expect(await row()).toEqual(before);
    // Publishing what is already live writes and records nothing.
    expect(await publishCareerPage(liveConfig(), "stale")).toMatchObject({ status: "ok", hasDraft: false });
    expect(await row()).toEqual(before);
    expect(await audit()).toEqual([]);
  });

  it("saves a draft without changing the live page or its date", async () => {
    const before = await row();
    expect(await saveDraft()).toMatchObject({ hasDraft: true });
    const after = await row();
    expect(after.careerPageConfig).toEqual(before.careerPageConfig);
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect(await getCareerPageEditorState()).toMatchObject({
      hasDraft: true,
      config: { hero: { headline: "DRAFTCANARY headline" } },
    });
  });

  it("keeps the draft out of every public read", async () => {
    await saveDraft();
    const slug = fx.workspaceId;
    const data = (await getCareerPageData(slug))!;
    const detail = (await getPublicJobDetail({ jobSlug, workspaceSlug: slug }))!;
    const tool = (tools: typeof jobsTools, name: string) =>
      tools.find((item) => item.name === name)!.run({}, { workspaceId: fx.workspaceId, appOrigin: "https://ci.example.invalid" } as never);
    const request = (path: string) => new Request(`https://ci.example.invalid${path}?workspace=${slug}`);

    const surfaces = {
      board: data,
      boardMetadata: await publicBoardMetadata(data.workspace, data.config),
      jobPage: detail,
      jobMetadata: await publicJobMetadata(detail.workspace, detail.config, detail.job),
      structuredData: jobPostingJsonLd(detail.workspace, detail.job, "https://ci.example.invalid/jobs/x"),
      applyForm: await getPublicJobApplicationContext({ jobSlug, workspaceSlug: slug }),
      publicApiList: await (await publicJobs(request("/api/public/v1/jobs"), {} as never)).json(),
      publicApiJob: await (
        await publicJob(request(`/api/public/v1/jobs/${jobSlug}`), { params: Promise.resolve({ slug: jobSlug }) } as never)
      ).json(),
      email: await getWorkspaceEmailBranding(fx.workspaceId),
      assistant: await getWorkspaceKnowledge(fx.workspaceId, "Career IT"),
      mcpJobs: await tool(jobsTools, "jobs_get_career_page"),
      mcpSettings: await tool(settingsTools, "settings_career_page_get"),
    };
    for (const [surface, value] of Object.entries(surfaces)) {
      expect(value, surface).toBeTruthy();
      expect(JSON.stringify(value).toLowerCase(), surface).not.toContain("draftcanary");
    }
    expect(surfaces.publicApiList).toMatchObject({ data: { language: "en" } });
    expect(surfaces.publicApiJob).toMatchObject({ data: { language: "en" } });
    expect(await getCareerSiteLocale(slug)).toBe("en");
    expect(await isRootBoardPublished()).toBe(true);
    // Indexing is on in the live page and off in the draft.
    expect((await sitemap()).map((entry) => entry.url).some((url) => url.endsWith(`/jobs/${jobSlug}`))).toBe(true);
  });

  it("publishes once, keeps the compliance settings and records who did it", async () => {
    const saved = await saveDraft();
    const published = await publishCareerPage(draftConfig(), saved.version);
    expect(published).toMatchObject({ status: "ok", hasDraft: false });
    // A retry after a lost answer changes nothing.
    expect(await publishCareerPage(draftConfig(), saved.version)).toMatchObject({ status: "ok" });
    const after = await row();
    expect(after.careerPageDraft).toBeNull();
    expect(after.careerPageConfig).toMatchObject({
      hero: { headline: "DRAFTCANARY headline" },
      compliance: { marker: "kept" },
    });
    expect((await getCareerPageData(fx.workspaceId))!.config.hero.headline).toBe("DRAFTCANARY headline");
    const entries = await audit();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ action: "career_page.updated", actorId: users[0] });
    expect(entries[0]!.createdAt).toBeInstanceOf(Date);
  });

  it("publishes once when the same publish arrives twice at the same time", async () => {
    const saved = await saveDraft();
    const results = await Promise.all([
      publishCareerPage(draftConfig(), saved.version),
      publishCareerPage(draftConfig(), saved.version),
    ]);
    expect(results.map((result) => result.status)).toEqual(["ok", "ok"]);
    expect(await audit()).toHaveLength(1);
  });

  it("does not let one editor silently replace another's work", async () => {
    const start = (await getCareerPageEditorState()).version;
    const mine = liveConfig();
    mine.hero.headline = "Mine";
    const theirs = liveConfig();
    theirs.hero.headline = "Theirs";

    const raced = await Promise.all([saveCareerPageDraft(mine, start), saveCareerPageDraft(theirs, start)]);
    expect(raced.map((result) => result.status).sort()).toEqual(["conflict", "ok"]);
    const winner = (await getCareerPageEditorState()).config.hero.headline;

    const loser = raced[0]!.status === "conflict" ? mine : theirs;
    expect(await publishCareerPage(loser, start)).toMatchObject({
      status: "conflict",
      changedBy: "Test owner",
      config: { hero: { headline: winner } },
    });
    expect(await discardCareerPageDraft(start)).toMatchObject({ status: "conflict" });
    expect((await row()).careerPageDraft).toMatchObject({ config: { hero: { headline: winner } } });
    expect((await row()).careerPageConfig).toMatchObject({ hero: { headline: "Published headline" } });

    // Saying so explicitly, with the version that was shown, goes through.
    const refused = await saveCareerPageDraft(loser, start);
    if (refused.status !== "conflict") throw new Error("expected a conflict");
    expect(await publishCareerPage(loser, refused.version)).toMatchObject({ status: "ok" });
  });

  it("refuses a save over a page somebody else published meanwhile", async () => {
    const start = (await getCareerPageEditorState()).version;
    const theirs = liveConfig();
    theirs.hero.headline = "Published by them";
    expect(await publishCareerPage(theirs, start)).toMatchObject({ status: "ok" });
    const mine = liveConfig();
    mine.hero.headline = "Mine";
    expect(await saveCareerPageDraft(mine, start)).toMatchObject({ status: "conflict", changedBy: null });
    expect(await publishCareerPage(mine, start)).toMatchObject({ status: "conflict" });
  });

  it("discards back to the live page, and editing back to it leaves no draft", async () => {
    const saved = await saveDraft();
    expect(await discardCareerPageDraft(saved.version)).toMatchObject({
      status: "ok",
      hasDraft: false,
      config: { hero: { headline: "Published headline" } },
    });
    expect((await audit()).map((entry) => entry.action)).toEqual(["career_page.draft_discarded"]);

    const again = await saveDraft();
    expect(await saveCareerPageDraft(liveConfig(), again.version)).toMatchObject({ status: "ok", hasDraft: false });
    expect((await row()).careerPageDraft).toBeNull();
  });

  it("keeps a draft's images from the orphan purge until the draft is gone", async () => {
    const saved = await saveDraft();
    expect(await findReferencedUploadTokens([IMAGE_ID])).toEqual(new Set([IMAGE_ID]));
    await discardCareerPageDraft(saved.version);
    expect(await findReferencedUploadTokens([IMAGE_ID])).toEqual(new Set());
    // Each lookup scans every text column of the database.
  }, 60_000);

  it("requires settings:edit and only ever touches the signed-in workspace", async () => {
    const saved = await saveDraft();
    const before = await row();
    const viewer = await addMember(fx.workspaceId, "viewer", "viewer");
    users.push(viewer);
    actAs(fx, viewer, "viewer");
    await expect(getCareerPageEditorState()).rejects.toThrow();
    await expect(createCareerPreviewPath()).rejects.toThrow();
    expect(await saveCareerPageDraft(liveConfig(), saved.version)).toEqual({ status: "forbidden" });
    expect(await publishCareerPage(draftConfig(), saved.version)).toEqual({ status: "forbidden" });
    expect(await discardCareerPageDraft(saved.version)).toEqual({ status: "forbidden" });
    expect(await row()).toEqual(before);

    // Another workspace's owner, holding this workspace's version and content.
    actAs(other);
    expect(await getCareerPageEditorState()).toMatchObject({ hasDraft: false });
    expect(await publishCareerPage(draftConfig(), saved.version)).toMatchObject({ status: "conflict" });
    expect(await discardCareerPageDraft(saved.version)).toMatchObject({ status: "ok", hasDraft: false });
    expect(await createCareerPreviewPath()).toBeNull();
    expect(await row()).toEqual(before);
    expect(await audit()).toEqual([]);
  });

  it("previews only the draft a link was made for, until it expires", async () => {
    await saveDraft();
    const path = (await createCareerPreviewPath())!;
    const token = path.replace("/preview/career/", "");
    expect((await getCareerPreviewData(token))!.config.hero.headline).toBe("DRAFTCANARY headline");

    const draft = (await row()).careerPageDraft as { id: string };
    const day = 24 * 60 * 60 * 1000;
    const claim = { workspaceId: fx.workspaceId, draftId: draft.id };
    expect(await getCareerPreviewData(createCareerPreviewToken(claim, Date.now() - day - 1))).toBeNull();
    // Signed for another workspace, or edited by hand.
    expect(await getCareerPreviewData(createCareerPreviewToken({ ...claim, workspaceId: other.workspaceId }))).toBeNull();
    expect(await getCareerPreviewData(createCareerPreviewToken({ ...claim, draftId: randomUUID() }))).toBeNull();
    const [payload, signature] = token.split(".");
    const forged = Buffer.from(JSON.stringify([other.workspaceId, draft.id, Date.now() + day])).toString("base64url");
    expect(await getCareerPreviewData(`${forged}.${signature}`)).toBeNull();
    expect(await getCareerPreviewData(`${payload}.${"A".repeat(signature!.length)}`)).toBeNull();
    expect(await getCareerPreviewData(payload!)).toBeNull();

    await discardCareerPageDraft((await getCareerPageEditorState()).version);
    await saveDraft();
    expect(await getCareerPreviewData(token)).toBeNull();
  });
});
