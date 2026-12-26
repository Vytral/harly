import { beforeEach, describe, expect, it, vi } from "vitest";

// Tests for importCandidatesAction. The DB layer is mocked with a result queue
// and the application itself is created by the shared service (covered against
// a real database in applications/create-application.integration.test.ts), so
// these assert the import's own rules: row validation, candidate reuse, the
// trash, an open job, and what is counted. The ATS fetchers have their own
// unit tests.

const mocks = vi.hoisted(() => {
  const selectQueue: (unknown[] | Error)[] = [];
  const transactionImpl = vi.fn();
  return {
    selectQueue,
    transactionImpl,
    requirePermission: vi.fn(),
    requireJobPermission: vi.fn(),
    insertResults: [] as unknown[][],
    createApplicationInTx: vi.fn(),
    runEffects: vi.fn(async () => undefined),
    fetchGreenhouseCandidateImportRows: vi.fn(),
    fetchWorkableCandidateImportRows: vi.fn(),
    fetchAshbyCandidateImportRows: vi.fn(),
    fetchLeverCandidateImportRows: vi.fn(),
    fetchJoinCandidateImportRows: vi.fn(),
  };
});

vi.mock("@harly/db", async () => {
  // A query builder whose `then` resolves to the next queued result, mirroring
  // drizzle's awaitable builder. Both `db.select` and `tx.select` share the
  // same queue so the order in importCandidatesAction is preserved.
  const makeQuery = () => {
    const q: Record<string, unknown> = {};
    q.then = (resolve: (v: unknown) => void, reject: (e: unknown) => void) => {
      const next = mocks.selectQueue.shift() ?? [];
      // A queued Error stands for a query that fails.
      return next instanceof Error
        ? Promise.reject(next).then(resolve, reject)
        : Promise.resolve(next).then(resolve);
    };
    q.from = () => q;
    q.where = () => q;
    q.orderBy = () => q;
    q.limit = () => q;
    return q;
  };
  return {
    // Pure stage-kind helpers are real: they pick the entry stage by kind.
    ...(await vi.importActual<typeof import("@harly/db/stage-kind")>(
      "@harly/db/stage-kind",
    )),
    db: {
      select: vi.fn(makeQuery),
      insert: vi.fn(() => ({
        values: () => ({
          returning: async () =>
            mocks.insertResults.shift() ?? [{ id: "app-1" }],
        }),
      })),
      transaction: (fn: (tx: unknown) => Promise<unknown>) =>
        mocks.transactionImpl(fn),
    },
    candidates: {},
    jobs: {},
    jobStages: {
      id: "jobStages.id",
      name: "jobStages.name",
      kind: "jobStages.kind",
      archivedAt: "jobStages.archivedAt",
      workspaceId: "jobStages.workspaceId",
      jobId: "jobStages.jobId",
      order: "jobStages.order",
    },
    applications: {},
    applicationStageHistory: {},
    activityEvents: {},
  };
});

vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: mocks.requirePermission,
  requireJobPermission: mocks.requireJobPermission,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/applications/create-application", () => ({
  createApplicationInTx: mocks.createApplicationInTx,
}));

vi.mock("./greenhouse", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./greenhouse")>()),
  fetchGreenhouseCandidateImportRows: mocks.fetchGreenhouseCandidateImportRows,
}));

vi.mock("./workable", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./workable")>()),
  fetchWorkableCandidateImportRows: mocks.fetchWorkableCandidateImportRows,
}));

vi.mock("./ashby", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ashby")>()),
  fetchAshbyCandidateImportRows: mocks.fetchAshbyCandidateImportRows,
}));

vi.mock("./lever", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lever")>()),
  fetchLeverCandidateImportRows: mocks.fetchLeverCandidateImportRows,
}));

vi.mock("./join", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./join")>()),
  fetchJoinCandidateImportRows: mocks.fetchJoinCandidateImportRows,
}));

import {
  importAshbyCandidatesAction,
  importCandidatesAction,
  importGreenhouseCandidatesAction,
  importJoinCandidatesAction,
  importLeverCandidatesAction,
  importWorkableCandidatesAction,
} from "./actions";

vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

const JOB_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "ws-1";

function row(
  overrides: Partial<{
    firstName: string;
    lastName: string;
    email: string;
  }> = {},
  rowNumber = 2,
) {
  return {
    rowNumber,
    values: {
      firstName: overrides.firstName ?? "Ada",
      lastName: overrides.lastName ?? "Lovelace",
      email: overrides.email ?? "ada@example.com",
      phone: "",
      location: "",
      linkedinUrl: "",
      githubUrl: "",
      websiteUrl: "",
      headline: "",
      summary: "",
      skills: "[]",
      educationEntries: "[]",
      experienceEntries: "[]",
    },
  };
}

describe("importCandidatesAction", () => {
  const OPEN_JOB = {
    id: JOB_ID,
    status: "open",
    publishedAt: new Date("2026-01-01T00:00:00Z"),
    validThrough: null,
    deletedAt: null,
  };

  beforeEach(() => {
    mocks.selectQueue.length = 0;
    mocks.insertResults.length = 0;
    mocks.transactionImpl.mockReset();
    mocks.createApplicationInTx.mockReset();
    mocks.runEffects.mockClear();
    mocks.fetchGreenhouseCandidateImportRows.mockReset();
    mocks.requirePermission.mockResolvedValue({
      user: { id: "user-1" },
      organization: { id: WORKSPACE_ID },
    });
    mocks.requireJobPermission.mockResolvedValue({
      user: { id: "user-1" },
      organization: { id: WORKSPACE_ID },
    });
    mocks.createApplicationInTx.mockResolvedValue({
      ok: true,
      effects: { run: mocks.runEffects },
    });

    // db.select(jobs) is the only query outside the per-row transaction.
    mocks.selectQueue.push([OPEN_JOB]);

    mocks.transactionImpl.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          select: () => {
            const q: Record<string, unknown> = {};
            q.then = (resolve: (v: unknown) => void) =>
              Promise.resolve(mocks.selectQueue.shift() ?? []).then(resolve);
            q.from = () => q;
            q.where = () => q;
            q.limit = () => q;
            return q;
          },
          insert: () => ({
            values: () => ({
              returning: async () =>
                mocks.insertResults.shift() ?? [{ id: "cand-new" }],
            }),
          }),
        };
        return fn(tx);
      },
    );
  });

  it("reports confirmed Greenhouse progress when a later batch fails", async () => {
    const rows = Array.from({ length: 501 }, (_, index) =>
      row({ email: index === 0 ? "not-an-email" : `candidate-${index}@example.com` }, index + 2),
    );
    mocks.fetchGreenhouseCandidateImportRows.mockResolvedValueOnce({ rows, skipped: 2 });
    mocks.selectQueue.push(
      ...Array.from({ length: 499 }, (_, index) => [{ id: `cand-${index}`, deletedAt: null }]),
      [],
    );

    const result = await importGreenhouseCandidatesAction({ jobId: JOB_ID, apiKey: "test-key" });

    expect(result).toMatchObject({
      success: false,
      partial: {
        imported: 499,
        alreadyInPipeline: 0,
        skipped: 2,
        errors: [expect.objectContaining({ row: 2 })],
      },
    });
    expect(mocks.createApplicationInTx).toHaveBeenCalledTimes(499);
  });

  it("does not report Greenhouse progress when the first batch fails", async () => {
    mocks.selectQueue.length = 0;
    mocks.fetchGreenhouseCandidateImportRows.mockResolvedValueOnce({ rows: [row()], skipped: 2 });

    const result = await importGreenhouseCandidatesAction({ jobId: JOB_ID, apiKey: "test-key" });

    expect(result.success).toBe(false);
    expect(result).not.toHaveProperty("partial");
    expect(mocks.createApplicationInTx).not.toHaveBeenCalled();
  });

  const PROVIDERS = [
    ["Greenhouse", mocks.fetchGreenhouseCandidateImportRows, () =>
      importGreenhouseCandidatesAction({ jobId: JOB_ID, apiKey: "test-key" })],
    ["Workable", mocks.fetchWorkableCandidateImportRows, () =>
      importWorkableCandidatesAction({ jobId: JOB_ID, subdomain: "acme", apiToken: "test-key" })],
    ["Ashby", mocks.fetchAshbyCandidateImportRows, () =>
      importAshbyCandidatesAction({ jobId: JOB_ID, apiKey: "test-key" })],
    ["Lever", mocks.fetchLeverCandidateImportRows, () =>
      importLeverCandidatesAction({ jobId: JOB_ID, apiKey: "test-key" })],
    ["JOIN", mocks.fetchJoinCandidateImportRows, () =>
      importJoinCandidatesAction({ jobId: JOB_ID, apiToken: "test-key" })],
  ] as const;

  /** 501 rows; the first batch saves 498, finds 1 already there and 1 bad row. */
  function queueFirstBatch(fetchRows: (typeof PROVIDERS)[number][1]) {
    const rows = Array.from({ length: 501 }, (_, index) =>
      row({ email: index === 0 ? "invalid" : `ada-${index}@example.com` }, index + 2),
    );
    fetchRows.mockResolvedValueOnce({ rows, skipped: 2 });
    mocks.createApplicationInTx.mockResolvedValueOnce({ ok: false, code: "alreadyApplied" });
    mocks.selectQueue.push(
      ...Array.from({ length: 499 }, (_, index) => [{ id: `cand-${index}`, deletedAt: null }]),
    );
  }

  const PARTIAL = {
    success: false,
    partial: {
      imported: 498,
      alreadyInPipeline: 1,
      notProcessed: 1,
      skipped: 2,
      errors: [expect.objectContaining({ row: 2 })],
    },
  };

  it.each(PROVIDERS)("keeps %s totals when a later batch returns a failure", async (_name, fetchRows, run) => {
    queueFirstBatch(fetchRows);
    mocks.selectQueue.push([]); // second batch: the job is gone

    await expect(run()).resolves.toMatchObject(PARTIAL);
  });

  it.each(PROVIDERS)("keeps %s totals when a later batch throws", async (_name, fetchRows, run) => {
    queueFirstBatch(fetchRows);
    mocks.selectQueue.push(new Error("connection lost"));

    await expect(run()).resolves.toMatchObject(PARTIAL);
  });

  it.each(PROVIDERS)("fails a %s import when no record could be read", async (name, fetchRows, run) => {
    fetchRows.mockResolvedValueOnce({ rows: [], skipped: 3 });

    await expect(run()).resolves.toEqual({
      success: false,
      error: `Nothing was imported: none of the 3 ${name} records could be read. Each was missing a first name, last name or email.`,
    });
    expect(mocks.createApplicationInTx).not.toHaveBeenCalled();
  });

  it.each(PROVIDERS)("keeps the %s summary when only some records could not be read", async (_name, fetchRows, run) => {
    fetchRows.mockResolvedValueOnce({ rows: [row()], skipped: 2 });
    mocks.selectQueue.push([]);

    await expect(run()).resolves.toMatchObject({ success: true, imported: 1, skipped: 2 });
  });

  it.each(PROVIDERS)("treats an empty %s account as a success", async (_name, fetchRows, run) => {
    fetchRows.mockResolvedValueOnce({ rows: [], skipped: 0 });

    await expect(run()).resolves.toMatchObject({ success: true, imported: 0 });
  });

  it("still counts saved rows when their follow-up delivery fails", async () => {
    mocks.selectQueue.push([]);
    mocks.runEffects.mockRejectedValueOnce(new Error("event bus down"));

    await expect(
      importCandidatesAction({ jobId: JOB_ID, rows: [row()] }),
    ).resolves.toMatchObject({ success: true, imported: 1 });
  });

  it("imports a new candidate through the shared service and delivers its effects", async () => {
    mocks.selectQueue.push([]); // tx.select(candidates): no existing candidate

    const result = await importCandidatesAction({ jobId: JOB_ID, rows: [row()] });

    expect(result).toMatchObject({ success: true, imported: 1, alreadyInPipeline: 0, errors: [] });
    expect(mocks.createApplicationInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        jobId: JOB_ID,
        channel: "csv_import",
        candidate: { kind: "existing", candidateId: "cand-new" },
        actorUserId: "user-1",
      }),
    );
    // Effects run once the row is stored, never inside the transaction.
    expect(mocks.runEffects).toHaveBeenCalledTimes(1);
  });

  it("counts a candidate already in this job's pipeline and creates nothing", async () => {
    mocks.selectQueue.push([{ id: "cand-existing", deletedAt: null }]);
    mocks.createApplicationInTx.mockResolvedValue({ ok: false, code: "alreadyApplied" });

    const result = await importCandidatesAction({
      jobId: JOB_ID,
      rows: [row({ email: "ada@example.com" })],
    });

    expect(result).toMatchObject({ success: true, imported: 0, alreadyInPipeline: 1 });
    expect(mocks.runEffects).not.toHaveBeenCalled();
  });

  it("reuses an existing candidate for a different job", async () => {
    mocks.selectQueue.push([{ id: "cand-existing", deletedAt: null }]);

    const result = await importCandidatesAction({ jobId: JOB_ID, rows: [row()] });

    expect(result).toMatchObject({ success: true, imported: 1 });
    expect(mocks.createApplicationInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ candidate: { kind: "existing", candidateId: "cand-existing" } }),
    );
  });

  it("reports a candidate in the trash instead of applying them", async () => {
    mocks.selectQueue.push([{ id: "cand-trashed", deletedAt: new Date() }]);

    const result = await importCandidatesAction({ jobId: JOB_ID, rows: [row()] });

    expect(result).toMatchObject({ success: true, imported: 0 });
    if (result.success) expect(result.errors[0]).toMatchObject({ reason: expect.stringMatching(/trash/i) });
    expect(mocks.createApplicationInTx).not.toHaveBeenCalled();
  });

  it("rejects an invalid email and continues with the rest of the batch", async () => {
    mocks.selectQueue.push([]); // tx.select(candidates) for the valid row

    const result = await importCandidatesAction({
      jobId: JOB_ID,
      rows: [row({ email: "not-an-email" }), row({ email: "grace@example.com" }, 3)],
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.imported).toBe(1);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toMatchObject({ row: 2, email: "not-an-email" });
    }
  });

  it("returns an error when the job is not found in the workspace", async () => {
    mocks.selectQueue.length = 0;
    mocks.selectQueue.push([]);

    const result = await importCandidatesAction({ jobId: JOB_ID, rows: [row()] });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/job not found/i);
    expect(mocks.createApplicationInTx).not.toHaveBeenCalled();
  });

  it.each([
    ["a draft", { status: "draft" }],
    ["a closed", { status: "closed" }],
    ["an expired", { validThrough: new Date("2020-01-01T00:00:00Z") }],
  ])("refuses to import into %s job", async (_name, overrides) => {
    mocks.selectQueue.length = 0;
    mocks.selectQueue.push([{ ...OPEN_JOB, ...overrides }]);

    const result = await importCandidatesAction({ jobId: JOB_ID, rows: [row()] });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/not open/i);
    expect(mocks.transactionImpl).not.toHaveBeenCalled();
  });

  it("reports a job without an open stage as a row error, not a crash", async () => {
    mocks.selectQueue.push([]);
    mocks.createApplicationInTx.mockResolvedValue({ ok: false, code: "notAccepting" });

    const result = await importCandidatesAction({ jobId: JOB_ID, rows: [row()] });

    expect(result.success).toBe(true);
    if (result.success) expect(result.errors[0]?.reason).toMatch(/open pipeline stage/i);
  });

  it("rejects when the caller lacks candidates:edit permission", async () => {
    mocks.requirePermission.mockRejectedValue(new Error("forbidden"));
    mocks.requireJobPermission.mockRejectedValue(new Error("forbidden"));

    const result = await importCandidatesAction({ jobId: JOB_ID, rows: [row()] });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/permission/i);
  });
});
