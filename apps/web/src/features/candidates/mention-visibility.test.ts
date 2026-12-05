import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getRolePolicy: vi.fn(),
  candidateScopeSql: vi.fn(),
  queue: [] as unknown[][],
}));

vi.mock("@harly/db", () => ({
  db: {},
  candidates: { id: "candidates.id", workspaceId: "candidates.workspaceId" },
  member: {},
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  getRolePolicy: mocks.getRolePolicy,
}));
vi.mock("@/features/search/scope", () => ({
  candidateScopeSql: mocks.candidateScopeSql,
}));
vi.mock("drizzle-orm", () => ({
  and: vi.fn(),
  eq: vi.fn(),
  inArray: vi.fn(),
}));

import { candidateMentionRecipients } from "./mention-visibility";

function executor() {
  return {
    select: () => {
      const query: Record<string, unknown> = {
        from: () => query,
        where: () => query,
        limit: () => query,
        then: (resolve: (value: unknown) => void) =>
          Promise.resolve(mocks.queue.shift() ?? []).then(resolve),
      };
      return query;
    },
  } as never;
}

const input = { workspaceId: "ws-1", candidateId: "cand-1" };

describe("candidateMentionRecipients", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.queue = [];
  });

  it("returns nobody without querying when no one is mentioned", async () => {
    const result = await candidateMentionRecipients(executor(), { ...input, userIds: [] });
    expect(result.size).toBe(0);
  });

  it("keeps an unrestricted member and drops one whose role cannot view candidates", async () => {
    mocks.queue = [[
      { userId: "admin", role: "admin" },
      { userId: "blocked", role: "no-candidates" },
    ]];
    mocks.getRolePolicy.mockImplementation(async (_ws: string, role: string) =>
      role === "admin"
        ? { permissions: ["candidates:view"], scope: {} }
        : { permissions: ["jobs:view"], scope: {} },
    );
    mocks.candidateScopeSql.mockReturnValue(undefined);

    const result = await candidateMentionRecipients(executor(), {
      ...input,
      userIds: ["admin", "blocked"],
    });

    expect([...result]).toEqual(["admin"]);
  });

  it("drops a scoped member whose scope does not reach the candidate", async () => {
    mocks.queue = [
      [
        { userId: "in-scope", role: "recruiter" },
        { userId: "out-of-scope", role: "recruiter" },
      ],
      [{ id: "cand-1" }], // visible for the first scoped member
      [], // not visible for the second
    ];
    mocks.getRolePolicy.mockResolvedValue({
      permissions: ["candidates:view"],
      scope: { jobAccess: "assigned", departments: [], regions: [] },
    });
    mocks.candidateScopeSql.mockReturnValue({ scope: true });

    const result = await candidateMentionRecipients(executor(), {
      ...input,
      userIds: ["in-scope", "out-of-scope"],
    });

    expect([...result]).toEqual(["in-scope"]);
    expect(mocks.getRolePolicy).toHaveBeenCalledTimes(1);
  });

  it("builds the scope predicate for each mentioned user, not the author", async () => {
    mocks.queue = [[{ userId: "mentioned", role: "recruiter" }], [{ id: "cand-1" }]];
    mocks.getRolePolicy.mockResolvedValue({
      permissions: ["candidates:view"],
      scope: { jobAccess: "assigned", departments: [], regions: [] },
    });
    mocks.candidateScopeSql.mockReturnValue({ scope: true });

    await candidateMentionRecipients(executor(), { ...input, userIds: ["mentioned"] });

    expect(mocks.candidateScopeSql).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "mentioned", workspaceId: "ws-1" }),
      "candidates.id",
    );
  });
});
