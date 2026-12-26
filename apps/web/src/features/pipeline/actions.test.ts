import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getWorkspaceContext: vi.fn(),
  sessionTransitionActor: vi.fn(),
  transitionApplications: vi.fn(),
  requireApplicationPermission: vi.fn(),
  sendStageUpdateForLastMove: vi.fn(),
}));

vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: mocks.getWorkspaceContext,
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: vi.fn(),
  requireJobPermission: vi.fn(),
  requireApplicationPermission: mocks.requireApplicationPermission,
}));
vi.mock("@/features/pipeline/stage-notify", () => ({
  sendStageUpdateForLastMove: mocks.sendStageUpdateForLastMove,
  previewStageUpdateEmail: vi.fn(),
}));
vi.mock("@/features/pipeline/offer-stage-email", () => ({
  automaticMoveNotification: vi.fn(async () => undefined),
}));
vi.mock("@/features/pipeline/session-actor", () => ({
  sessionTransitionActor: mocks.sessionTransitionActor,
}));
vi.mock("@/features/applications/transitions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/applications/transitions")>()),
  transitionApplications: mocks.transitionApplications,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

import { ConcurrencyConflictError } from "@/lib/concurrent";
import { TransitionError } from "@/features/applications/transitions";

import {
  bulkMoveApplications,
  emailCandidateStageUpdate,
  moveApplicationInPipeline,
  updateApplicationStatus,
} from "./actions";

const WORKSPACE_ID = "ws-1";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getWorkspaceContext.mockResolvedValue({
    organization: { id: WORKSPACE_ID },
    user: { id: "user-1" },
  });
  mocks.sessionTransitionActor.mockResolvedValue({ userId: "user-1", authorize: vi.fn() });
  mocks.transitionApplications.mockResolvedValue({ applications: [] });
});

function lastTransition() {
  return mocks.transitionApplications.mock.calls.at(-1)![0] as {
    applicationIds: string[];
    transition: Record<string, unknown>;
  };
}

describe("moveApplicationInPipeline", () => {
  it("moves through the core with the drag's column order and origin stage", async () => {
    const result = await moveApplicationInPipeline({
      workspaceId: WORKSPACE_ID,
      applicationId: "a1",
      fromStageId: "s1",
      toStageId: "s2",
      orderedApplicationIds: ["a0", "a1"],
    });
    expect(result.success).toBe(true);
    expect(lastTransition()).toMatchObject({
      applicationIds: ["a1"],
      transition: { kind: "move", toStageId: "s2", fromStageId: "s1", orderedApplicationIds: ["a0", "a1"] },
    });
    // A plain move never routes a decision stage; that is the caller's job.
    expect(lastTransition().transition.terminalDestination).toBeUndefined();
  });

  it("surfaces a decision destination as a typed decisionRequired result", async () => {
    mocks.transitionApplications.mockRejectedValue(
      new TransitionError("decisionRequired", "x", "rejected"),
    );
    const result = await moveApplicationInPipeline({
      workspaceId: WORKSPACE_ID,
      applicationId: "a1",
      fromStageId: null,
      toStageId: "s-rejected",
      orderedApplicationIds: [],
    });
    expect(result).toMatchObject({ success: false, code: "decisionRequired", decision: "rejected" });
    expect(result.error).toMatch(/reject/i);
  });

  it("reports a permission refusal as a permission error, not 'unable to move'", async () => {
    mocks.transitionApplications.mockRejectedValue(new TransitionError("permissionDenied"));
    const result = await moveApplicationInPipeline({
      workspaceId: WORKSPACE_ID,
      applicationId: "a1",
      fromStageId: null,
      toStageId: "s2",
      orderedApplicationIds: [],
    });
    expect(result).toMatchObject({ success: false, code: "permissionDenied" });
    expect(result.error).toMatch(/permission/i);
  });

  it("maps a lost race to the conflict message and an unexpected error to the fallback", async () => {
    mocks.transitionApplications.mockRejectedValueOnce(new ConcurrencyConflictError());
    expect(
      await moveApplicationInPipeline({ workspaceId: WORKSPACE_ID, applicationId: "a1", fromStageId: null, toStageId: "s2", orderedApplicationIds: [] }),
    ).toMatchObject({ success: false, code: "concurrencyConflict" });

    mocks.transitionApplications.mockRejectedValueOnce(new Error("boom"));
    expect(
      await moveApplicationInPipeline({ workspaceId: WORKSPACE_ID, applicationId: "a1", fromStageId: null, toStageId: "s2", orderedApplicationIds: [] }),
    ).toMatchObject({ success: false, code: "failed" });
  });

  it("refuses another workspace without touching the core", async () => {
    const result = await moveApplicationInPipeline({
      workspaceId: "other",
      applicationId: "a1",
      fromStageId: null,
      toStageId: "s2",
      orderedApplicationIds: [],
    });
    expect(result.success).toBe(false);
    expect(mocks.transitionApplications).not.toHaveBeenCalled();
  });
});

describe("bulkMoveApplications", () => {
  it("validates the selection before calling the core", async () => {
    for (const applicationIds of [[], ["a", "a"], Array.from({ length: 101 }, (_, i) => `a${i}`)]) {
      expect(
        await bulkMoveApplications({ workspaceId: WORKSPACE_ID, applicationIds, toStageId: "s" }),
      ).toMatchObject({ success: false, code: "invalid" });
    }
    expect(mocks.transitionApplications).not.toHaveBeenCalled();
  });

  it("says what the limit is when the selection is too large", async () => {
    const applicationIds = Array.from({ length: 101 }, (_, i) => `a${i}`);
    const move = await bulkMoveApplications({ workspaceId: WORKSPACE_ID, applicationIds, toStageId: "s" });
    expect(move.error).toMatch(/at most 100 applications/i);
    const status = await updateApplicationStatus({ workspaceId: WORKSPACE_ID, applicationIds, status: "withdrawn" });
    expect(status.error).toMatch(/at most 100 applications/i);
    expect(mocks.transitionApplications).not.toHaveBeenCalled();
  });

  it("moves all applications in one atomic call, refusing decision stages", async () => {
    await bulkMoveApplications({ workspaceId: WORKSPACE_ID, applicationIds: ["a", "b"], toStageId: "s" });
    expect(lastTransition()).toMatchObject({
      applicationIds: ["a", "b"],
      transition: { kind: "move", toStageId: "s" },
    });
    expect(lastTransition().transition.terminalDestination).toBeUndefined();
  });
});

describe("updateApplicationStatus", () => {
  const base = { workspaceId: WORKSPACE_ID, applicationIds: ["a1"] };

  it("requires a rejection decision to reject", async () => {
    const result = await updateApplicationStatus({ ...base, status: "rejected" });
    expect(result).toMatchObject({ success: false, code: "invalid" });
    expect(mocks.transitionApplications).not.toHaveBeenCalled();
  });

  it("passes the rejection decision through", async () => {
    const rejection = { reasonCode: "skills_mismatch", note: "n", sendEmail: false };
    await updateApplicationStatus({ ...base, status: "rejected", rejection });
    expect(lastTransition().transition).toEqual({ kind: "reject", rejection });
  });

  it("maps each status to its transition", async () => {
    await updateApplicationStatus({ ...base, status: "hired" });
    expect(lastTransition().transition).toEqual({ kind: "hire" });
    await updateApplicationStatus({ ...base, status: "withdrawn" });
    expect(lastTransition().transition).toEqual({ kind: "withdraw" });
  });

  it("reactivates without emailing the candidate unless asked", async () => {
    await updateApplicationStatus({ ...base, status: "active" });
    expect(lastTransition().transition).toEqual({ kind: "reactivate", sendEmail: false });
    await updateApplicationStatus({ ...base, status: "active", reactivation: { sendEmail: true } });
    expect(lastTransition().transition).toEqual({ kind: "reactivate", sendEmail: true });
  });

  it("rejects an invalid selection or status", async () => {
    expect(
      await updateApplicationStatus({ ...base, applicationIds: [], status: "hired" }),
    ).toMatchObject({ success: false });
    expect(
      await updateApplicationStatus({ ...base, status: "archived" as never }),
    ).toMatchObject({ success: false });
    expect(mocks.transitionApplications).not.toHaveBeenCalled();
  });

  it("tells the caller when an open offer's signature could not be revoked", async () => {
    mocks.transitionApplications.mockRejectedValue(new TransitionError("offerSigningRevocationFailed"));
    expect(await updateApplicationStatus({ ...base, status: "hired" })).toMatchObject({
      success: false,
      code: "offerSigningRevocationFailed",
    });
  });
});

describe("who is emailed by a move", () => {
  it("passes the recruiter's choice to the core for a single move", async () => {
    await moveApplicationInPipeline({
      workspaceId: WORKSPACE_ID,
      applicationId: "a1",
      fromStageId: "s1",
      toStageId: "s2",
      orderedApplicationIds: [],
      notifyCandidate: false,
    });
    expect(lastTransition().transition.notifyCandidate).toBe(false);

    await moveApplicationInPipeline({
      workspaceId: WORKSPACE_ID,
      applicationId: "a1",
      fromStageId: "s1",
      toStageId: "s2",
      orderedApplicationIds: [],
      notifyCandidate: true,
    });
    expect(lastTransition().transition.notifyCandidate).toBe(true);
  });

  it("passes the choice for a bulk move", async () => {
    await bulkMoveApplications({
      workspaceId: WORKSPACE_ID,
      applicationIds: ["a", "b"],
      toStageId: "s",
      notifyCandidate: true,
    });
    expect(lastTransition().transition.notifyCandidate).toBe(true);
  });

  it("leaves the stage setting in charge when a caller sends no choice (MCP, assistant defaults)", async () => {
    await moveApplicationInPipeline({
      workspaceId: WORKSPACE_ID,
      applicationId: "a1",
      fromStageId: null,
      toStageId: "s2",
      orderedApplicationIds: [],
    });
    expect("notifyCandidate" in lastTransition().transition).toBe(false);
    await bulkMoveApplications({ workspaceId: WORKSPACE_ID, applicationIds: ["a"], toStageId: "s" });
    expect("notifyCandidate" in lastTransition().transition).toBe(false);
  });
});

describe("emailCandidateStageUpdate", () => {
  const input = { workspaceId: WORKSPACE_ID, applicationId: "a1", stageId: "s2" };

  it("sends the update for the move the toast is about", async () => {
    mocks.requireApplicationPermission.mockResolvedValue(undefined);
    mocks.sendStageUpdateForLastMove.mockResolvedValue({ sent: true });
    expect(await emailCandidateStageUpdate(input)).toEqual({ success: true, emailWarning: undefined });
    expect(mocks.requireApplicationPermission).toHaveBeenCalledWith("candidates:move", "a1");
    expect(mocks.sendStageUpdateForLastMove).toHaveBeenCalledWith({ ...input, actorUserId: "user-1" });
  });

  it("refuses without the move permission and sends nothing", async () => {
    mocks.requireApplicationPermission.mockRejectedValue(new Error("nope"));
    expect(await emailCandidateStageUpdate(input)).toMatchObject({ success: false, code: "permissionDenied" });
    expect(mocks.sendStageUpdateForLastMove).not.toHaveBeenCalled();
  });

  it("refuses another workspace", async () => {
    expect(await emailCandidateStageUpdate({ ...input, workspaceId: "other" })).toMatchObject({
      success: false,
      code: "permissionDenied",
    });
    expect(mocks.sendStageUpdateForLastMove).not.toHaveBeenCalled();
  });

  it("tells the recruiter when the candidate moved on", async () => {
    mocks.requireApplicationPermission.mockResolvedValue(undefined);
    mocks.sendStageUpdateForLastMove.mockResolvedValue({ sent: false, reason: "notCurrent" });
    expect(await emailCandidateStageUpdate(input)).toMatchObject({ success: false, code: "invalid" });
  });
});
