import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getWorkspaceContext: vi.fn(),
  requireInterviewPermission: vi.fn(),
  retry: vi.fn(),
  rows: [] as unknown[],
}));

function query() {
  const chain: Record<string, unknown> = {};
  chain.from = () => chain;
  chain.where = () => chain;
  chain.limit = async () => mocks.rows;
  return chain;
}

vi.mock("@harly/db", () => ({
  db: { select: () => query() },
  interviewSyncs: { id: "syncId", workspaceId: "syncWorkspaceId", interviewId: "syncInterviewId" },
}));
vi.mock("drizzle-orm", () => ({
  and: (...values: unknown[]) => values,
  eq: (...values: unknown[]) => values,
}));
vi.mock("@/features/workspaces/context", () => ({ getWorkspaceContext: mocks.getWorkspaceContext }));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requireInterviewPermission: mocks.requireInterviewPermission,
}));
vi.mock("./sync-retry", () => ({ retryInterviewSyncForWorkspace: mocks.retry }));
vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

import { retryInterviewSyncAction } from "./sync-actions";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getWorkspaceContext.mockResolvedValue({ organization: { id: "ws-1" } });
  mocks.requireInterviewPermission.mockResolvedValue(undefined);
  mocks.retry.mockResolvedValue({ success: true });
  mocks.rows = [{ interviewId: "iv-1" }];
});

describe("retryInterviewSyncAction", () => {
  it("retries a sync for a caller who may manage that interview", async () => {
    const result = await retryInterviewSyncAction({ syncId: "sync-1" });

    expect(result).toEqual({ success: true });
    expect(mocks.requireInterviewPermission).toHaveBeenCalledWith("interviews:manage", "iv-1");
    expect(mocks.retry).toHaveBeenCalledWith({ workspaceId: "ws-1", syncId: "sync-1" });
  });

  it("refuses a caller without interviews:manage on the interview's job, and calls no provider", async () => {
    mocks.requireInterviewPermission.mockRejectedValue(new Error("no permission"));

    const result = await retryInterviewSyncAction({ syncId: "sync-1" });

    expect(result.success).toBe(false);
    expect(mocks.retry).not.toHaveBeenCalled();
  });

  it("answers an unknown or foreign sync like a refusal, without checking anything else", async () => {
    mocks.rows = [];

    const result = await retryInterviewSyncAction({ syncId: "foreign-sync" });

    expect(result).toEqual({ success: false, error: "Couldn't retry this sync. Try again." });
    expect(mocks.requireInterviewPermission).not.toHaveBeenCalled();
    expect(mocks.retry).not.toHaveBeenCalled();
  });
});
