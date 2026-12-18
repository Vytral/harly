import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import {
  db,
  jobHiringTeam,
  jobStages,
  jobs,
  member,
  organization,
  user,
  workspaceSettings,
} from "@harly/db";
import { jobCreateSchema } from "@harly/validators";

/**
 * Brand-new instance, no integrations: one owner, one workspace, nothing else
 * configured (no workspace_settings, no AI, no email, no storage). A job with
 * only a title must be creatable, must get its default pipeline + hiring team,
 * must refuse to publish without readable content, and once published must be
 * visible on the public pages. Covers the dashboard server actions and the
 * REST v1 service against a REAL migrated Postgres (never mocks the DB).
 *
 *   RUN_JOB_CREATE_INTEGRATION=1 DATABASE_URL=... pnpm --filter web exec vitest run \
 *     src/features/jobs/job-creation.integration.test.ts
 */
const runJobCreateIntegration = process.env.RUN_JOB_CREATE_INTEGRATION === "1";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "" }));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: ctx.workspaceId, name: "Fresh", slug: "fresh" },
    user: { id: ctx.userId, email: "owner@fresh.test", name: "Owner", image: null },
    membership: { id: "membership", role: "owner" },
    role: "owner",
    roleKey: "owner",
    session: {},
  })),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));

vi.mock("@/lib/audit-log", () => ({ logAuditEvent: vi.fn(async () => undefined) }));

import { changeJobStatusAction, createJobAction, updateJobAction } from "./actions";
import { getPublicJobDetail, getWorkspaceDefaultJobVisibility } from "./data";

const getPublicJob = async (slug: string) =>
  (await getPublicJobDetail({ jobSlug: slug }))?.job ?? null;
import { createJobForApi, serializeJob } from "./service";

function form(entries: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

describe.skipIf(!runJobCreateIntegration)("job creation on a fresh instance (database)", () => {
  const tag = randomUUID().slice(0, 8);
  const workspaceId = `fresh-${tag}`;
  const userId = `fresh-user-${tag}`;

  beforeAll(async () => {
    ctx.workspaceId = workspaceId;
    ctx.userId = userId;
    await db.insert(organization).values({
      id: workspaceId,
      name: "Fresh workspace",
      slug: `fresh-${tag}`,
      createdAt: new Date(),
    });
    await db.insert(user).values({
      id: userId,
      name: "Owner",
      email: `owner-${tag}@fresh.test`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.insert(member).values({
      id: `fresh-member-${tag}`,
      organizationId: workspaceId,
      userId,
      role: "owner",
      status: "active",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  afterAll(async () => {
    await db.delete(organization).where(eq(organization.id, workspaceId));
    await db.delete(user).where(eq(user.id, userId));
  });

  it("dashboard: 'Save as draft' with ONLY a title creates a draft with pipeline and hiring team", async () => {
    const created = await createJobAction(form({ title: `Only title ${tag}`, intent: "draft" }));
    expect(created).toMatchObject({ success: true, published: false });
    const jobId = created.jobId!;
    const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
    expect(job.status).toBe("draft");
    expect(job.description).toBe("");
    expect(job.employmentType).toBe("full_time");
    expect(job.workplaceType).toBe("remote");
    expect(job.publishedAt).toBeNull();

    const stages = await db.select().from(jobStages).where(eq(jobStages.jobId, jobId));
    expect(stages.length).toBeGreaterThanOrEqual(3);
    expect(stages.map((s) => s.kind)).toEqual(
      expect.arrayContaining(["applied", "hired"]),
    );
    const team = await db.select().from(jobHiringTeam).where(eq(jobHiringTeam.jobId, jobId));
    expect(team.map((t) => t.userId)).toEqual([userId]);

    // A draft must NOT be public.
    expect(await getPublicJob(job.slug)).toBeNull();
  });

  it("dashboard: publishing with only a title is refused and creates nothing", async () => {
    const title = `Publish no content ${tag}`;
    await expect(
      createJobAction(form({ title, intent: "continue" })),
    ).resolves.toMatchObject({ success: false, code: "descriptionRequired" });
    const rows = await db
      .select()
      .from(jobs)
      .where(and(eq(jobs.workspaceId, workspaceId), eq(jobs.title, title)));
    expect(rows).toHaveLength(0);
  });

  it("dashboard: draft -> publish is blocked without a description, allowed with one, then public", async () => {
    const created = await createJobAction(form({ title: `Publishable ${tag}`, intent: "draft" }));
    const jobId = created.jobId!;

    await expect(
      changeJobStatusAction({ jobId, status: "open" }),
    ).resolves.toMatchObject({ success: false, code: "descriptionRequired" });
    const [stillDraft] = await db.select().from(jobs).where(eq(jobs.id, jobId));
    expect(stillDraft.status).toBe("draft");

    await db
      .update(jobs)
      .set({ description: "<p>Build and ship the hiring product with us.</p>" })
      .where(eq(jobs.id, jobId));
    await expect(changeJobStatusAction({ jobId, status: "open" })).resolves.toEqual({
      success: true,
    });

    const [published] = await db.select().from(jobs).where(eq(jobs.id, jobId));
    expect(published.status).toBe("open");
    expect(published.publishedAt).toBeInstanceOf(Date);
    const publicJob = await getPublicJob(published.slug);
    expect(publicJob?.id).toBe(jobId);
    expect(publicJob?.title).toBe(`Publishable ${tag}`);
  });

  it("dashboard: creating directly with title + description and 'Publish' goes public", async () => {
    const created = await createJobAction(
      form({
        title: `Direct publish ${tag}`,
        description: "<p>A real description with enough words in it.</p>",
        intent: "continue",
      }),
    );
    expect(created).toMatchObject({ success: true, published: true });
    const jobId = created.jobId!;
    const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
    expect(job.status).toBe("open");
    expect((await getPublicJob(job.slug))?.id).toBe(jobId);
  });

  it("workspace default initializes the form, while omitted callers retain public visibility", async () => {
    await db.insert(workspaceSettings).values({
      organizationId: workspaceId,
      defaultJobVisibility: "internal",
    }).onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set: { defaultJobVisibility: "internal" },
    });
    try {
      expect(await getWorkspaceDefaultJobVisibility(workspaceId)).toBe("internal");
      const created = await createJobAction(form({
        title: `Omitted visibility ${tag}`,
        intent: "draft",
      }));
      expect(created).toMatchObject({ success: true, published: false });
      const [job] = await db.select().from(jobs).where(eq(jobs.id, created.jobId!));
      expect(job.visibility).toBe("public");
      expect(await getPublicJob(job.slug)).toBeNull();

      const explicitlyInternal = await createJobAction(form({
        title: `Internal from form ${tag}`,
        visibility: "internal",
        intent: "draft",
      }));
      const [internal] = await db.select().from(jobs).where(eq(jobs.id, explicitlyInternal.jobId!));
      expect(internal.visibility).toBe("internal");
    } finally {
      await db.delete(workspaceSettings).where(eq(workspaceSettings.organizationId, workspaceId));
    }
  });

  it("API v1: schema accepts a title-only body and defaults the rest", () => {
    const parsed = jobCreateSchema.parse({ title: "API only title" });
    expect(parsed.description).toBe("");
    expect(parsed.employmentType).toBe("full_time");
    expect(parsed.workplaceType).toBe("remote");
    // Publishing through the API still needs content.
    expect(
      jobCreateSchema.safeParse({ title: "x", status: "open" }).success,
    ).toBe(false);
  });

  it("API v1: createJobForApi with title only yields a draft with pipeline, team and no public page", async () => {
    const values = jobCreateSchema.parse({ title: `API draft ${tag}` });
    const job = await createJobForApi({ workspaceId, actorUserId: userId, values });
    const body = serializeJob(job);
    expect(body.status).toBe("draft");
    expect(body.publishedAt).toBeNull();

    const stages = await db.select().from(jobStages).where(eq(jobStages.jobId, job.id));
    expect(stages.length).toBeGreaterThanOrEqual(3);
    const team = await db.select().from(jobHiringTeam).where(eq(jobHiringTeam.jobId, job.id));
    expect(team.map((t) => t.userId)).toEqual([userId]);
    expect(await getPublicJob(job.slug)).toBeNull();
  });

  it("API v1: createJobForApi published with a description is public", async () => {
    const values = jobCreateSchema.parse({
      title: `API open ${tag}`,
      description: "Public description for the API job.",
      status: "open",
    });
    const job = await createJobForApi({ workspaceId, actorUserId: userId, values });
    expect(job.status).toBe("open");
    expect((await getPublicJob(job.slug))?.id).toBe(job.id);
  });

  describe("editing a job", () => {
    const body = (jobId: string, extra: Record<string, string> = {}) =>
      form({
        jobId,
        title: `Edited ${tag}`,
        description: "<p>A real description with enough words in it.</p>",
        applicationQuestionsJson: "[]",
        ...extra,
      });

    async function publishedJob(extra: Record<string, string> = {}) {
      const created = await createJobAction(
        form({
          title: `Live ${randomUUID().slice(0, 6)}`,
          description: "<p>A real description with enough words in it.</p>",
          intent: "continue",
          ...extra,
        }),
      );
      return created.jobId!;
    }

    it("saving never changes the status: a live job stays live, even with the draft intent", async () => {
      const jobId = await publishedJob();

      const saved = await updateJobAction(body(jobId, { intent: "draft" }));

      expect(saved).toMatchObject({ success: true, jobId });
      const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
      expect(job?.status).toBe("open");
      expect(job?.publishedAt).toBeInstanceOf(Date);
    });

    it("changes visibility on edit and leaves it unchanged when older callers omit it", async () => {
      const jobId = await publishedJob();
      const [before] = await db.select().from(jobs).where(eq(jobs.id, jobId));
      expect(before?.visibility).toBe("public");

      const internalForm = body(jobId, { visibility: "internal" });
      await expect(updateJobAction(internalForm)).resolves.toMatchObject({ success: true });
      const [internal] = await db.select().from(jobs).where(eq(jobs.id, jobId));
      expect(internal?.status).toBe("open");
      expect(internal?.visibility).toBe("internal");
      expect(await getPublicJob(internal!.slug)).toBeNull();

      const legacyForm = body(jobId);
      legacyForm.delete("visibility");
      await expect(updateJobAction(legacyForm)).resolves.toMatchObject({ success: true });
      const [stillInternal] = await db.select().from(jobs).where(eq(jobs.id, jobId));
      expect(stillInternal?.visibility).toBe("internal");
    });

    it("refuses to blank the content of a live job", async () => {
      const jobId = await publishedJob();

      const saved = await updateJobAction(body(jobId, { description: "", contentSectionsJson: "[]" }));

      expect(saved).toMatchObject({ success: false, code: "descriptionRequired" });
    });

    it("keeps the apply-until day open through its end in the workspace time zone", async () => {
      await db.insert(workspaceSettings).values({
        organizationId: workspaceId,
        timezone: "America/Santiago",
      });
      try {
        const jobId = await publishedJob({ validThrough: "2099-12-01" });

        const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));

        // 23:59:59.999 on Dec 1 in Santiago (UTC-3) is 02:59:59.999 UTC on Dec 2.
        expect(job?.validThrough?.toISOString()).toBe("2099-12-02T02:59:59.999Z");
      } finally {
        await db.delete(workspaceSettings).where(eq(workspaceSettings.organizationId, workspaceId));
      }
    });

    it("refuses to publish with an apply-until date in the past", async () => {
      const created = await createJobAction(
        form({
          title: `Past ${tag}`,
          description: "<p>A real description with enough words in it.</p>",
          validThrough: "2001-01-01",
          intent: "continue",
        }),
      );

      expect(created).toMatchObject({ success: false, code: "validThroughPast" });
      const rows = await db
        .select()
        .from(jobs)
        .where(and(eq(jobs.workspaceId, workspaceId), eq(jobs.title, `Past ${tag}`)));
      expect(rows).toHaveLength(0);
    });

    it("uses the existing spelling of a department, ignoring case", async () => {
      await createJobAction(form({ title: `Dept A ${tag}`, department: "Platform Team", intent: "draft" }));
      const second = await createJobAction(
        form({ title: `Dept B ${tag}`, department: "platform team", intent: "draft" }),
      );

      const [job] = await db.select().from(jobs).where(eq(jobs.id, second.jobId!));
      expect(job?.department).toBe("Platform Team");
    });

    it("saves what the form shows: clearing a field clears it", async () => {
      const jobId = await publishedJob({ location: "Madrid", salaryMin: "10", salaryMax: "20", currency: "EUR", salaryPeriod: "hourly" });
      const [before] = await db.select().from(jobs).where(eq(jobs.id, jobId));
      expect(before).toMatchObject({ location: "Madrid", salaryPeriod: "hourly", openings: 1 });

      await updateJobAction(body(jobId, { location: "", openings: "3" }));

      const [after] = await db.select().from(jobs).where(eq(jobs.id, jobId));
      expect(after?.location).toBeNull();
      expect(after?.openings).toBe(3);
    });

    it("never wipes the screening questions when the payload is missing", async () => {
      const jobId = await publishedJob({
        applicationQuestionsJson: JSON.stringify([{ label: "Why us?", type: "text", required: true }]),
      });
      const missing = body(jobId);
      missing.delete("applicationQuestionsJson");

      await updateJobAction(missing);

      const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
      expect((job?.applicationConfig as { questions: unknown[] }).questions).toHaveLength(1);
    });
  });
});
