import { beforeEach, describe, expect, it, vi } from "vitest";

// A candidate from the talent pool is assigned to a job through the shared
// application service: the job must be open, the duplicate rule and the entry
// stage are the service's. Its rules run against a real database in
// applications/create-application.integration.test.ts and assign.integration.test.ts;
// here only what the action decides is checked: scope, and how a refusal reads.

const mocks = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  requireJobPermission: vi.fn(),
  requireCandidatePermission: vi.fn(),
  createApplication: vi.fn(),
}));

vi.mock("@harly/db", () => ({
  db: {},
  poolEntries: {},
  candidates: {},
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: mocks.requirePermission,
  requireJobPermission: mocks.requireJobPermission,
  requireCandidatePermission: mocks.requireCandidatePermission,
}));
vi.mock("@/features/applications/create-application", () => ({
  createApplication: mocks.createApplication,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/i18n/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

import { assignFromPoolToJobAction, bulkAssignFromPoolToJobAction } from "./actions";

const CANDIDATE_ID = "11111111-1111-4111-8111-111111111111";
const JOB_ID = "22222222-2222-4222-8222-222222222222";

describe("talent pool assignment", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireJobPermission.mockResolvedValue(undefined);
    mocks.requireCandidatePermission.mockResolvedValue(undefined);
    mocks.requirePermission.mockResolvedValue({
      user: { id: "user-1" },
      organization: { id: "ws-1" },
    });
    mocks.createApplication.mockResolvedValue({ ok: true, application: { id: "app-1" } });
  });

  it("creates the application through the shared service as the pool channel", async () => {
    const result = await assignFromPoolToJobAction({ candidateId: CANDIDATE_ID, jobId: JOB_ID });

    expect(result).toEqual({ success: true });
    expect(mocks.createApplication).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      jobId: JOB_ID,
      channel: "pool",
      candidate: { kind: "existing", candidateId: CANDIDATE_ID },
      actorUserId: "user-1",
    });
  });

  it.each([
    ["jobNotOpen", /jobNotOpen/],
    ["jobNotFound", /jobNotOpen/],
    ["alreadyApplied", /alreadyApplied/],
    ["notAccepting", /noOpenStage/],
    ["candidateNotFound", /candidateNotFound/],
  ])("explains a refusal (%s)", async (code, message) => {
    mocks.createApplication.mockResolvedValue({ ok: false, code });

    const result = await assignFromPoolToJobAction({ candidateId: CANDIDATE_ID, jobId: JOB_ID });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(message);
  });

  it("refuses an out-of-scope job before creating anything", async () => {
    mocks.requireJobPermission.mockRejectedValue(new Error("You are not assigned to this job."));

    await expect(
      assignFromPoolToJobAction({ candidateId: CANDIDATE_ID, jobId: JOB_ID }),
    ).rejects.toThrow(/not assigned/i);
    expect(mocks.requireJobPermission).toHaveBeenCalledWith("candidates:edit", JOB_ID);
    expect(mocks.createApplication).not.toHaveBeenCalled();
  });

  it("refuses an out-of-scope candidate", async () => {
    mocks.requireCandidatePermission.mockRejectedValue(
      new Error("You do not have access to this candidate."),
    );

    await expect(
      assignFromPoolToJobAction({ candidateId: CANDIDATE_ID, jobId: JOB_ID }),
    ).rejects.toThrow(/access to this candidate/i);
    expect(mocks.createApplication).not.toHaveBeenCalled();
  });

  it("bulk assign rejects an out-of-scope job and counts out-of-scope candidates as failed", async () => {
    mocks.requireJobPermission.mockRejectedValueOnce(new Error("You are not assigned to this job."));
    await expect(
      bulkAssignFromPoolToJobAction({ candidateIds: [CANDIDATE_ID], jobId: JOB_ID }),
    ).rejects.toThrow(/not assigned/i);

    mocks.requireCandidatePermission.mockRejectedValue(new Error("nope"));
    const result = await bulkAssignFromPoolToJobAction({
      candidateIds: [CANDIDATE_ID],
      jobId: JOB_ID,
    });
    expect(result).toMatchObject({ assigned: 0, failed: 1 });
    expect(mocks.createApplication).not.toHaveBeenCalled();
  });
});
