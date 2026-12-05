import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireCandidatePermission: vi.fn(),
  dismissDuplicatePair: vi.fn(),
  restoreDuplicatePair: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/i18n/server", () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requireCandidatePermission: mocks.requireCandidatePermission,
}));
vi.mock("@/features/candidates/duplicate-dismissals", () => ({
  dismissDuplicatePair: mocks.dismissDuplicatePair,
  restoreDuplicatePair: mocks.restoreDuplicatePair,
}));

import { dismissDuplicateAction, restoreDuplicateAction } from "./duplicate-actions";

const a = "11111111-1111-4111-8111-111111111111";
const b = "22222222-2222-4222-8222-222222222222";
const context = { organization: { id: "ws" }, user: { id: "user" } };

describe("duplicate decisions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireCandidatePermission.mockResolvedValue(context);
    mocks.dismissDuplicatePair.mockResolvedValue(true);
  });

  it("checks edit permission and scope on both candidates", async () => {
    await expect(dismissDuplicateAction({ candidateId: a, otherCandidateId: b })).resolves.toEqual({ success: true });
    expect(mocks.requireCandidatePermission).toHaveBeenCalledWith("candidates:edit", a);
    expect(mocks.requireCandidatePermission).toHaveBeenCalledWith("candidates:edit", b);
    expect(mocks.dismissDuplicatePair).toHaveBeenCalledWith({
      workspaceId: "ws",
      actorId: "user",
      candidateId: a,
      otherCandidateId: b,
    });
  });

  it("refuses when the other candidate is out of reach", async () => {
    mocks.requireCandidatePermission.mockResolvedValueOnce(context).mockRejectedValueOnce(new Error("scope"));
    const result = await dismissDuplicateAction({ candidateId: a, otherCandidateId: b });
    expect(result).toEqual({ success: false, error: "noPermission" });
    expect(mocks.dismissDuplicatePair).not.toHaveBeenCalled();
  });

  it("refuses to undo without permission", async () => {
    mocks.requireCandidatePermission.mockRejectedValue(new Error("denied"));
    const result = await restoreDuplicateAction({ candidateId: a, otherCandidateId: b });
    expect(result.success).toBe(false);
    expect(mocks.restoreDuplicatePair).not.toHaveBeenCalled();
  });

  it("rejects malformed ids", async () => {
    expect(await dismissDuplicateAction({ candidateId: "x", otherCandidateId: b })).toEqual({
      success: false,
      error: "invalidRequest",
    });
  });
});
