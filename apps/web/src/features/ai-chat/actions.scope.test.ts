import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rows: [] as unknown[],
  getWorkspaceContextOrNull: vi.fn(),
  getCurrentPermissions: vi.fn(),
  requireCandidatePermission: vi.fn(),
}));

vi.mock("@harly/db", () => ({
  aiConversations: {},
  candidates: {},
  db: {
    select: () => {
      const query: Record<string, unknown> = {
        from: () => query,
        where: () => query,
        limit: async () => mocks.rows,
      };
      return query;
    },
  },
}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContextOrNull: mocks.getWorkspaceContextOrNull,
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  getCurrentPermissions: mocks.getCurrentPermissions,
  requireCandidatePermission: mocks.requireCandidatePermission,
}));
vi.mock("@/features/search/data", () => ({ searchWorkspace: vi.fn() }));
vi.mock("./data", () => ({
  getConversationMessages: vi.fn(),
  listConversations: vi.fn(),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

import { getCandidateContextAction } from "./actions";

describe("getCandidateContextAction role scope", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getWorkspaceContextOrNull.mockResolvedValue({ organization: { id: "ws-1" } });
    mocks.getCurrentPermissions.mockResolvedValue(["candidates:view"]);
    mocks.rows = [{ id: "cand-1", firstName: "Ada", lastName: "Test", email: "ada@example.test" }];
  });

  it("resolves a candidate the caller can open", async () => {
    mocks.requireCandidatePermission.mockResolvedValue(undefined);

    await expect(getCandidateContextAction("cand-1")).resolves.toEqual({
      id: "cand-1",
      name: "Ada Test",
      email: "ada@example.test",
    });
    expect(mocks.requireCandidatePermission).toHaveBeenCalledWith("candidates:view", "cand-1");
  });

  it("returns null, without reading the candidate, when scope denies it", async () => {
    mocks.requireCandidatePermission.mockRejectedValue(new Error("You do not have access to this candidate."));

    await expect(getCandidateContextAction("cand-1")).resolves.toBeNull();
  });
});
