import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { applications, candidates, customRoles, db, defaultStageRows, jobStages, jobs } from "@harly/db";

import {
  createAuthorizationFixture,
  RECRUITER_PERMISSIONS,
  type AuthorizationFixture,
} from "@/test-support/authorization-fixture";
import { createPipelineFixture, runPipelineIntegration } from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));

vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: ctx.workspaceId, name: "Auth", slug: "auth" },
    user: { id: ctx.userId, email: "auth@example.test", name: "Auth User", image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  })),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));

import { listJobsWithStats } from "./data";
import { departmentKey } from "./department";
import { getJobsSummary, listJobsPage, type JobRow } from "./list";
import { JOB_SORTS, parseJobFilter, serializeJobFilter, type JobFilter } from "./list-filter";

type Row = Awaited<ReturnType<typeof listJobsWithStats>>[number];

/** The list as the browser computed it before the server did: the oracle. */
function before(rows: Row[], filter: JobFilter) {
  const q = filter.q.trim().toLowerCase();
  const found = rows.filter((job) => {
    if (q) {
      const haystack = [job.title, job.department, job.location].filter(Boolean).join(" ").toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    if (filter.status && job.status !== filter.status) return false;
    if (filter.dept && departmentKey(job.department) !== departmentKey(filter.dept)) return false;
    if (filter.type && job.employmentType !== filter.type) return false;
    if (filter.workplace && job.workplaceType !== filter.workplace) return false;
    return true;
  });
  return [...found].sort((a, b) => {
    if (filter.sort === "title") return a.title.localeCompare(b.title);
    if (filter.sort === "applicants") return b.applicants - a.applicants;
    if (filter.sort === "oldest") return a.createdAt.getTime() - b.createdAt.getTime();
    return b.createdAt.getTime() - a.createdAt.getTime();
  });
}

async function everyPage(filter: JobFilter, limit: number) {
  const rows: JobRow[] = [];
  let cursor: string | undefined;
  let total = 0;
  do {
    const page = await listJobsPage(filter, { cursor, limit });
    rows.push(...page.rows);
    total = page.total;
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return { rows, total };
}

describe.skipIf(!runPipelineIntegration)("jobs list paged on the server (database)", () => {
  let fx: AuthorizationFixture;

  const actAs = (roleKey: string, userId = fx.users.full) => {
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = userId;
    ctx.roleKey = roleKey;
  };

  beforeAll(async () => {
    fx = await createAuthorizationFixture();
    const titles = ["Zebra keeper", "éclair chef", "Editor", "editor", "Ångström analyst", "100% remote_lead", "QA", "qa", "Niño mentor", "Nobody"];
    const departments = ["Engineering", "engineering ", "  Data   Science", "data science", null, "", "Legal"];
    const locations = ["Berlin", "São Paulo", null, "", "Remote hub"];
    const types = ["full_time", "part_time", "contract", "internship"] as const;
    const workplaces = ["remote", "hybrid", "onsite"] as const;
    const statuses = ["draft", "open", "closed"] as const;
    const base = Date.parse("2026-01-01T00:00:00Z");
    const seeded = Array.from({ length: 42 }, (_, index) => ({
      // Not an RFC 4122 id: a cursor must take whatever the column holds.
      id: randomUUID().replace(/^(.{14})./, "$10"),
      workspaceId: fx.workspaceId,
      title: index < 20 ? titles[index % titles.length]! : `Role ${String(index).padStart(2, "0")}`,
      slug: `list-${index}-${randomUUID().slice(0, 6)}`,
      department: departments[index % departments.length],
      location: locations[index % locations.length],
      employmentType: types[index % types.length]!,
      workplaceType: workplaces[index % workplaces.length]!,
      status: statuses[index % statuses.length]!,
      description: "Synthetic",
      createdById: fx.users.full,
      createdAt: new Date(base + ((index * 17) % 42) * 3_600_000),
      deletedAt: index === 41 ? new Date() : null,
    }));
    await db.insert(jobs).values(seeded);
    const stages = await db
      .insert(jobStages)
      .values(seeded.flatMap((job) => defaultStageRows({ workspaceId: fx.workspaceId, jobId: job.id })))
      .returning();
    const stageOf = new Map(stages.filter((stage) => stage.kind === "applied").map((stage) => [stage.jobId, stage.id]));

    const people = Array.from({ length: 8 }, (_, index) => ({
      id: randomUUID(),
      workspaceId: fx.workspaceId,
      firstName: "List",
      lastName: `Person ${index}`,
      email: `list-${index}-${randomUUID().slice(0, 8)}@example.test`,
      // A trashed person leaves every count.
      deletedAt: index === 7 ? new Date() : null,
    }));
    await db.insert(candidates).values(people);
    await db.insert(applications).values(
      seeded.flatMap((job, index) =>
        people.slice(index % 2 === 0 ? 0 : 5, (index % 9) + (index % 2)).map((person, nth) => ({
          workspaceId: fx.workspaceId,
          candidateId: person.id,
          jobId: job.id,
          currentStageId: stageOf.get(job.id)!,
          status: (["active", "hired", "rejected"] as const)[nth % 3]!,
          source: nth === 1 ? "csv_import" : "public_form",
          appliedAt: new Date(nth % 2 === 0 ? Date.now() - 3_600_000 : base),
        })),
      ),
    );
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  it("lists the same jobs in the same order as before, filter by filter and in pairs", async () => {
    actAs(fx.roleKeys.full);
    const all = await listJobsWithStats();
    expect(all.length).toBeGreaterThan(40);
    const values: [keyof JobFilter, string][] = [
      ...["editor", "QA", "são", "100%", "_lead", "ñ", "engineering berlin", "science", "nothing-has-this"].map(
        (value) => ["q", value] as [keyof JobFilter, string],
      ),
      ...["draft", "open", "closed"].map((value) => ["status", value] as [keyof JobFilter, string]),
      ...["Engineering", "data science", "Legal", "Nowhere"].map((value) => ["dept", value] as [keyof JobFilter, string]),
      ...["full_time", "part_time", "contract", "internship"].map((value) => ["type", value] as [keyof JobFilter, string]),
      ...["remote", "hybrid", "onsite"].map((value) => ["workplace", value] as [keyof JobFilter, string]),
    ];
    const combinations: Record<string, string>[] = [{}];
    values.forEach(([key, value], index) => {
      combinations.push({ [key]: value });
      for (const [other, second] of values.slice(index + 1)) {
        if (other !== key) combinations.push({ [key]: value, [other]: second });
      }
    });

    let matched = 0;
    for (const [index, combination] of combinations.entries()) {
      for (const sort of JOB_SORTS) {
        const filter = parseJobFilter({ ...combination, sort });
        // The address round-trips to the same filter.
        expect(parseJobFilter(new URLSearchParams(serializeJobFilter(filter)))).toEqual(filter);
        const expected = before(all, filter);
        const got = await everyPage(filter, index % 2 === 0 ? 7 : 50);
        const label = serializeJobFilter(filter);
        // Titles and counts tie: compare what the order is made of, then the set.
        const orderKey = (job: Row | JobRow) =>
          sort === "title" ? job.title : sort === "applicants" ? job.applicants : job.createdAt.getTime();
        expect(got.rows.map(orderKey), label).toEqual(expected.map(orderKey));
        // Ties keep the newest first, as the stable sort over the newest-first rows did.
        expect(got.rows.map((job) => job.id), label).toEqual(expected.map((job) => job.id));
        expect(got.total, label).toBe(expected.length);
        matched += expected.length;
      }
    }
    expect(matched).toBeGreaterThan(1000);
  }, 180_000);

  it("counts each listed job and the figures above the list as before", async () => {
    actAs(fx.roleKeys.full);
    const all = await listJobsWithStats();
    const { rows } = await everyPage(parseJobFilter({}), 500);
    const counts = (job: Row | JobRow) => [job.id, job.applicants, job.activeApplicants, job.hiredApplicants, job.newApplicants];
    expect(rows.map(counts)).toEqual(all.map(counts));
    const sum = (key: "applicants" | "newApplicants") => all.reduce((total, job) => total + job[key], 0);
    const of = (status: string) => all.filter((job) => job.status === status).length;
    expect(await getJobsSummary()).toEqual({
      draft: of("draft"),
      open: of("open"),
      closed: of("closed"),
      applicants: sum("applicants"),
      newApplicants: sum("newApplicants"),
    });
  });

  it("keeps to the caller's job scope and workspace, on every page and figure", async () => {
    const other = await createPipelineFixture();
    try {
      actAs(fx.roleKeys.scoped, fx.users.scoped);
      const inScope = (await listJobsWithStats()).map((job) => job.id);
      for (const sort of JOB_SORTS) {
        const scoped = await everyPage(parseJobFilter({ sort }), 1);
        expect(scoped.rows.map((job) => job.id).sort()).toEqual([...inScope].sort());
        expect(scoped.total).toBe(inScope.length);
      }
      const summary = await getJobsSummary();
      expect(summary.draft + summary.open + summary.closed).toBe(inScope.length);
      actAs(fx.roleKeys.full);
      const everything = await everyPage(parseJobFilter({}), 50);
      expect(everything.rows.map((job) => job.id)).not.toContain(other.jobId);
      // A cursor made elsewhere can only move the start, never widen the list.
      const forged = JSON.stringify([null, "2099-01-01T00:00:00.000000Z", other.jobId]);
      const page = await listJobsPage(parseJobFilter({}), { cursor: forged, limit: 500 });
      expect(page.rows.map((job) => job.id)).not.toContain(other.jobId);
    } finally {
      await other.cleanup();
    }
  });

  it("refuses a role that may not view jobs, and a cursor that is not one", async () => {
    const key = `nojobs-${randomUUID().slice(0, 8)}`;
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key,
      name: key,
      permissions: RECRUITER_PERMISSIONS.filter((permission) => permission !== "jobs:view"),
      scope: { jobAccess: "all", departments: [], regions: [] },
    });
    actAs(key);
    await expect(listJobsPage(parseJobFilter({}))).rejects.toThrow();
    await expect(getJobsSummary()).rejects.toThrow();
    actAs(fx.roleKeys.full);
    await expect(listJobsPage(parseJobFilter({}), { cursor: "1 or 1=1" })).rejects.toThrow();
  });
});
