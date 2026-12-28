import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The XML job feed on a real database: off until turned on, exactly the jobs
// of the career page, and who may turn it on. The staff context is the only fake.

const context = vi.hoisted(() => ({
  organization: { id: "", slug: "" },
  user: { id: "", email: "feed-it@example.test" },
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

import { GET as rootFeed } from "@/app/(public)/jobs.xml/route";
import { GET as boardFeed } from "@/app/(public)/board/[workspaceSlug]/feed.xml/route";
import { listOpenJobsForWorkspaceSlug } from "@/features/jobs/data";
import { addMember, removeUsers } from "@/test-support/member-fixture";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

import { saveJobFeedEnabledAction } from "./actions";
import { readJobFeed } from "./feed";
import { getJobFeedSettings } from "./settings";

const DAY = 86_400_000;

describe.skipIf(!runPipelineIntegration)("job feed", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  const users: string[] = [];
  let owner: string;
  let interviewer: string;

  const actAs = (userId: string, roleKey: string) => {
    context.organization = { id: fx.workspaceId, slug: fx.workspaceId };
    context.user.id = userId;
    context.roleKey = roleKey;
  };
  const addJob = async (fixture: PipelineFixture, title: string, values: Partial<typeof jobs.$inferInsert> = {}) => {
    const { jobId } = await fixture.addJob();
    await db.update(jobs).set({ title, ...values }).where(eq(jobs.id, jobId));
  };
  const titles = (xml: string) => [...xml.matchAll(/<title><!\[CDATA\[(.*?)\]\]><\/title>/g)].map((match) => match[1]).sort();
  const boardRequest = (slug: string, headers: Record<string, string> = {}) =>
    boardFeed(new Request("https://ci.example.invalid/feed.xml", { headers }), { params: Promise.resolve({ workspaceSlug: slug }) });

  beforeAll(async () => {
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    owner = await addMember(fx.workspaceId, "owner", "owner");
    interviewer = await addMember(fx.workspaceId, "interviewer", "interviewer");
    users.push(owner, interviewer);

    await db.update(jobs).set({ title: "Open role" }).where(eq(jobs.id, fx.jobId));
    await addJob(fx, "Draft role", { status: "draft", publishedAt: null });
    await addJob(fx, "Closed role", { status: "closed" });
    await addJob(fx, "Trashed role", { deletedAt: new Date() });
    await addJob(fx, "Scheduled role", { publishedAt: new Date(Date.now() + DAY) });
    await addJob(fx, "Expired role", { validThrough: new Date(Date.now() - DAY) });
    await addJob(other, "Another workspace role");
    // The other workspace holds the site root, so this one answers under /board.
    await db.update(organization).set({ createdAt: new Date("1901-01-01") }).where(eq(organization.id, other.workspaceId));
  });

  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
    await removeUsers(users);
  });

  it("is off until somebody turns it on", async () => {
    expect(await readJobFeed(fx.workspaceId)).toBeNull();
    const response = await boardRequest(fx.workspaceId);
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("is turned on only by somebody who edits settings", async () => {
    actAs(interviewer, "interviewer");
    await expect(saveJobFeedEnabledAction(true)).rejects.toThrow();
    expect(await readJobFeed(fx.workspaceId)).toBeNull();

    actAs(owner, "owner");
    expect(await saveJobFeedEnabledAction(true)).toEqual({ ok: true });
    const [audit] = await db.select().from(auditLogs).where(eq(auditLogs.workspaceId, fx.workspaceId));
    expect(audit?.action).toBe("settings.job_feed_enabled");
    expect(await getJobFeedSettings(fx.workspaceId)).toMatchObject({ enabled: true });
    // Nothing changes for any other workspace.
    expect(await readJobFeed(other.workspaceId)).toBeNull();
  });

  it("lists exactly the jobs of the career page", async () => {
    const xml = (await readJobFeed(fx.workspaceId))!;
    const careerPage = (await listOpenJobsForWorkspaceSlug(fx.workspaceId)).jobs.map((job) => job.title).sort();
    expect(titles(xml)).toEqual(careerPage);
    expect(careerPage).toEqual(["Open role"]);
    for (const secret of [fx.workspaceId + "<", fx.jobId, fx.userId, owner, "example.test</"]) {
      expect(xml).not.toContain(secret);
    }
  });

  it("answers XML that caches can check again", async () => {
    const response = await boardRequest(fx.workspaceId);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/xml; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
    const again = await boardRequest(fx.workspaceId, { "if-none-match": response.headers.get("etag")! });
    expect(again.status).toBe(304);
  });

  it("serves the root workspace at /jobs.xml", async () => {
    // The oldest organization is the one at the site root; other suites share the database.
    await db.update(organization).set({ createdAt: new Date("1900-01-01") }).where(eq(organization.id, fx.workspaceId));
    const response = await rootFeed(new Request("https://ci.example.invalid/jobs.xml"));
    expect(titles(await response.text())).toEqual(["Open role"]);
    await expect(boardRequest(fx.workspaceId)).rejects.toThrow("NEXT_REDIRECT");
    expect((await getJobFeedSettings(fx.workspaceId)).url).toBe("https://ci.example.invalid/jobs.xml");
  });

  it("stops at once when turned off", async () => {
    actAs(owner, "owner");
    await saveJobFeedEnabledAction(false);
    expect(await readJobFeed(fx.workspaceId)).toBeNull();
    const [row] = await db.select().from(workspaceSettings).where(eq(workspaceSettings.organizationId, fx.workspaceId));
    expect(row?.jobFeedEnabled).toBe(false);
  });
});
