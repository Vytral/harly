import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  selectQueue: [] as unknown[][],
  requirePermission: vi.fn(),
  requireCandidatePermission: vi.fn(),
  requireJobPermission: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
}));

vi.mock("drizzle-orm", () => ({
  and: vi.fn(),
  eq: vi.fn(),
  inArray: vi.fn(),
  isNull: vi.fn(),
  sql: vi.fn(),
}));

vi.mock("@harly/db", () => ({
  db: {
    select: vi.fn(() => {
      const query: Record<string, unknown> = {
        then: (resolve: (value: unknown) => void) =>
          Promise.resolve(mocks.selectQueue.shift() ?? []).then(resolve),
        from: () => query,
        where: () => query,
        limit: () => query,
      };
      return query;
    }),
    insert: mocks.insert,
    update: mocks.update,
  },
  applications: {},
  applicationStageHistory: {},
  candidates: {},
  jobs: {},
  poolEntries: {},
}));

vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: mocks.requirePermission,
  requireCandidatePermission: mocks.requireCandidatePermission,
  requireJobPermission: mocks.requireJobPermission,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/applications/create-application", () => ({ createApplication: vi.fn() }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

import {
  addToPoolAction,
  bulkRemoveFromPoolAction,
  removeFromPoolAction,
} from "./actions";

const CANDIDATE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const JOB = "33333333-3333-4333-8333-333333333333";

describe("talent pool role scope", () => {
  beforeEach(() => {
    mocks.selectQueue = [];
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue({
      user: { id: "user-1" },
      organization: { id: "workspace-1" },
    });
    mocks.requireCandidatePermission.mockResolvedValue(undefined);
    mocks.requireJobPermission.mockResolvedValue(undefined);
    mocks.update.mockReturnValue({ set: () => ({ where: async () => undefined }) });
  });

  it("add: an out-of-scope candidate answers like an unknown one and inserts nothing", async () => {
    mocks.requireCandidatePermission.mockRejectedValue(new Error("no access"));
    const outOfScope = await addToPoolAction({ candidateId: CANDIDATE });

    mocks.requireCandidatePermission.mockResolvedValue(undefined);
    mocks.selectQueue = [[]];
    const unknown = await addToPoolAction({ candidateId: CANDIDATE });

    expect(outOfScope).toEqual(unknown);
    expect(outOfScope.success).toBe(false);
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("add: checks job scope for the optional jobId", async () => {
    mocks.requireJobPermission.mockRejectedValue(new Error("not assigned"));

    const result = await addToPoolAction({ candidateId: CANDIDATE, jobId: JOB });

    expect(mocks.requireJobPermission).toHaveBeenCalledWith("candidates:edit", JOB);
    expect(result.success).toBe(false);
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("remove: an out-of-scope candidate looks like one that is not in the pool", async () => {
    mocks.requireCandidatePermission.mockRejectedValue(new Error("no access"));
    const outOfScope = await removeFromPoolAction({ candidateId: CANDIDATE });

    mocks.requireCandidatePermission.mockResolvedValue(undefined);
    mocks.selectQueue = [[]];
    const notInPool = await removeFromPoolAction({ candidateId: CANDIDATE });

    expect(outOfScope).toEqual(notInPool);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("bulk remove: only removes entries of candidates the caller can reach", async () => {
    mocks.requireCandidatePermission.mockImplementation(
      async (_permission: string, candidateId: string) => {
        if (candidateId === OTHER) throw new Error("no access");
      },
    );
    // The entry query is already filtered by id, so the mock returns what the
    // database would for the reachable id only.
    mocks.selectQueue = [[{ id: "entry-1", candidateId: CANDIDATE }]];

    const result = await bulkRemoveFromPoolAction({ candidateIds: [CANDIDATE, OTHER] });

    expect(result).toEqual({ success: true });
    expect(mocks.update).toHaveBeenCalledTimes(1);
  });

  it("bulk remove: reports nothing to remove when no candidate is reachable", async () => {
    mocks.requireCandidatePermission.mockRejectedValue(new Error("no access"));

    const result = await bulkRemoveFromPoolAction({ candidateIds: [CANDIDATE] });

    expect(result.success).toBe(false);
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
