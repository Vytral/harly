import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  existing: null as Record<string, unknown> | null,
  setArg: null as Record<string, unknown> | null,
  statusResult: null as unknown,
  statusCalls: [] as unknown[],
}));

vi.mock("server-only", () => ({}));
vi.mock("@harly/db", () => {
  const chain = (rows: () => unknown[]) => {
    const c: Record<string, unknown> = {};
    for (const m of ["from", "where", "orderBy"]) c[m] = () => c;
    c.limit = () => Promise.resolve(rows());
    return c;
  };
  const tx = {
    update: () => ({
      set: (arg: Record<string, unknown>) => {
        state.setArg = arg;
        return {
          where: () => ({
            returning: () => Promise.resolve([{ ...state.existing, ...arg, createdAt: new Date(), updatedAt: new Date(), publishedAt: null }]),
          }),
        };
      },
    }),
  };
  return {
    db: {
      select: (fields?: unknown) => chain(() => (!fields && state.existing ? [state.existing] : [])),
      transaction: (fn: (t: unknown) => unknown) => fn(tx),
    },
    defaultStageRows: vi.fn(),
    jobApprovalRequests: {},
    jobHiringTeam: {},
    jobs: {},
    jobStages: {},
  };
});
vi.mock("@/lib/public-origin", () => ({ getHarlyPublicOrigin: () => "http://x" }));
vi.mock("./data", () => ({ publicJobVisibilityConditions: vi.fn() }));
vi.mock("./slug", () => ({ generateUniqueJobSlug: vi.fn() }));
// The lifecycle rules (blockers, approval, events) are covered against a real
// database in lifecycle.integration.test.ts; here only the API mapping matters.
vi.mock("./lifecycle", () => ({
  applyJobStatusChange: vi.fn(async (_tx: unknown, input: unknown) => {
    state.statusCalls.push(input);
    return state.statusResult;
  }),
  recordJobUpdated: vi.fn(async () => ({ publish: vi.fn(async () => undefined) })),
  changeJobStatus: vi.fn(),
  trashJobSafely: vi.fn(),
}));

import { updateJobForApi } from "./service";

const base = {
  id: "j1",
  workspaceId: "w1",
  title: "T",
  description: "desc",
  status: "draft",
  visibility: "public",
  department: "Eng",
  location: "Remote",
  employmentType: "full_time",
  workplaceType: "remote",
  requirements: "r",
  benefits: "b",
  keywords: [],
  salaryMin: 10,
  salaryMax: 20,
  currency: "USD",
  salaryPeriod: "annual",
  publishedAt: null,
};

describe("updateJobForApi", () => {
  beforeEach(() => {
    state.existing = { ...base };
    state.setArg = null;
    state.statusCalls = [];
    state.statusResult = {
      ok: true,
      job: { ...base, status: "open" },
      previousStatus: "draft",
      changed: true,
      effects: { publish: vi.fn(async () => undefined) },
    };
  });

  it("lets null clear optional fields while absent keeps them", async () => {
    await updateJobForApi({
      workspaceId: "w1",
      jobId: "j1",
      values: { department: null, salaryMin: null, salaryMax: null, salaryPeriod: null },
    });
    expect(state.setArg).toMatchObject({
      department: null,
      salaryMin: null,
      salaryMax: null,
      salaryPeriod: null,
      location: "Remote",
      currency: "USD",
    });
  });

  it("changes visibility when provided and preserves it when omitted", async () => {
    await updateJobForApi({ workspaceId: "w1", jobId: "j1", values: { visibility: "internal" } });
    expect(state.setArg).toMatchObject({ visibility: "internal" });

    state.existing = { ...base, visibility: "internal" };
    state.setArg = null;
    await updateJobForApi({ workspaceId: "w1", jobId: "j1", values: { title: "Updated" } });
    expect(state.setArg).not.toHaveProperty("visibility");
  });

  it("maps a refused publish to 422, and a pending approval to 409", async () => {
    state.existing = { ...base, description: "" };
    state.statusResult = { ok: false, code: "descriptionRequired" };
    await expect(
      updateJobForApi({ workspaceId: "w1", jobId: "j1", values: { status: "open" } }),
    ).rejects.toMatchObject({ status: 422 });

    state.statusResult = { ok: false, code: "pendingApproval" };
    await expect(
      updateJobForApi({ workspaceId: "w1", jobId: "j1", values: { status: "open" } }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it.each(["<p><br></p>", "&nbsp;&nbsp;&nbsp;", "short"])("refuses unreadable published content: %s", async (description) => {
    state.existing = { ...base, status: "open", description: "A valid description" };
    await expect(updateJobForApi({ workspaceId: "w1", jobId: "j1", values: { description } }))
      .rejects.toMatchObject({ status: 422 });
    expect(state.setArg).toBeNull();
  });

  it("publishes a dashboard-created job with sections and no description", async () => {
    state.existing = { ...base, description: "", contentSections: [{ id: "requirements", title: "Requirements", body: "Relevant experience" }] };
    await expect(updateJobForApi({ workspaceId: "w1", jobId: "j1", values: { status: "open" } })).resolves.toBeDefined();
    // Status goes through the lifecycle service, never a raw column write.
    expect(state.setArg).toBeNull();
    expect(state.statusCalls).toEqual([
      expect.objectContaining({ jobId: "j1", status: "open", source: "api" }),
    ]);
  });

  it("validates a partial salary update against the stored row", async () => {
    // Stored range is 10-20: raising only the minimum above the maximum is invalid.
    await expect(
      updateJobForApi({ workspaceId: "w1", jobId: "j1", values: { salaryMin: 50 } }),
    ).rejects.toMatchObject({ status: 422 });
    expect(state.setArg).toBeNull();

    // Clearing the currency while an amount remains is invalid too.
    await expect(
      updateJobForApi({ workspaceId: "w1", jobId: "j1", values: { currency: null } }),
    ).rejects.toMatchObject({ status: 422 });

    await expect(
      updateJobForApi({ workspaceId: "w1", jobId: "j1", values: { salaryMin: 15 } }),
    ).resolves.toBeDefined();
  });

  it("does not block unrelated updates on a legacy row with an invalid range", async () => {
    state.existing = { ...base, salaryMin: 90, salaryMax: 20 };
    await expect(
      updateJobForApi({ workspaceId: "w1", jobId: "j1", values: { title: "New" } }),
    ).resolves.toBeDefined();
  });
});
