import { describe, expect, it, vi } from "vitest";

vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/features/pipeline/emails", () => ({
  sendPipelineEmails: vi.fn(async () => ({ queued: 0, sent: 0, failed: 0 })),
}));

import type { db } from "@harly/db";

import { ConcurrencyConflictError } from "@/lib/concurrent";

import {
  TransitionError,
  candidateEmailKind,
  permissionForTransition,
  transitionApplications,
  type TransitionActor,
} from "./transitions";

describe("permissionForTransition", () => {
  it("derives the permission from the transition, never from the caller", () => {
    expect(permissionForTransition("move")).toBe("candidates:move");
    expect(permissionForTransition("reject")).toBe("candidates:reject");
    expect(permissionForTransition("hire")).toBe("candidates:edit");
    expect(permissionForTransition("withdraw")).toBe("candidates:edit");
    expect(permissionForTransition("reactivate")).toBe("candidates:edit");
  });
});

describe("candidateEmailKind", () => {
  const move = {
    previousStatus: "active" as const,
    nextStatus: "active" as const,
    fromStageOrder: 1,
    toStageOrder: 3,
    toStageCandidateUpdatesEnabled: true,
  };

  it("emails a forward move into a stage with updates on", () => {
    expect(candidateEmailKind(move)).toBe("stage");
  });

  it("never says 'moving forward' on a backward or same-position move", () => {
    expect(candidateEmailKind({ ...move, fromStageOrder: 4, toStageOrder: 2 })).toBeNull();
    expect(candidateEmailKind({ ...move, fromStageOrder: 3, toStageOrder: 3 })).toBeNull();
  });

  it("stays silent when the origin position is unknown", () => {
    expect(candidateEmailKind({ ...move, fromStageOrder: null })).toBeNull();
  });

  it("respects the per-stage toggle and an explicit opt-out", () => {
    expect(candidateEmailKind({ ...move, toStageCandidateUpdatesEnabled: false })).toBeNull();
    expect(candidateEmailKind({ ...move, notifyCandidate: false })).toBeNull();
  });

  it("lets the caller choose: true sends, false suppresses, omitted follows the stage setting", () => {
    expect(candidateEmailKind({ ...move, notifyCandidate: true })).toBe("stage");
    expect(candidateEmailKind({ ...move, notifyCandidate: false })).toBeNull();
    expect(candidateEmailKind({ ...move })).toBe("stage");
  });

  it("still never says 'moving forward' on a backward move, even when asked", () => {
    expect(
      candidateEmailKind({ ...move, fromStageOrder: 4, toStageOrder: 2, notifyCandidate: true }),
    ).toBeNull();
  });

  it("emails a rejection only when the decision says so, and only for a new rejection", () => {
    const reject = { ...move, nextStatus: "rejected" as const };
    expect(candidateEmailKind({ ...reject, rejectionSendEmail: true })).toBe("rejected");
    expect(candidateEmailKind({ ...reject, rejectionSendEmail: false })).toBeNull();
    expect(
      candidateEmailKind({ ...reject, previousStatus: "rejected", rejectionSendEmail: true }),
    ).toBeNull();
    // The stage toggle does not gate a rejection the recruiter chose to send.
    expect(
      candidateEmailKind({ ...reject, rejectionSendEmail: true, toStageCandidateUpdatesEnabled: false }),
    ).toBe("rejected");
  });

  it("does not email on hire or withdrawal", () => {
    expect(candidateEmailKind({ ...move, nextStatus: "hired" })).toBeNull();
    expect(candidateEmailKind({ ...move, nextStatus: "withdrawn" })).toBeNull();
  });

  it("emails a reactivation only on request, and still respects the stage toggle", () => {
    const reopen = { ...move, previousStatus: "rejected" as const, fromStageOrder: 9, toStageOrder: 2 };
    expect(candidateEmailKind(reopen)).toBeNull();
    expect(candidateEmailKind({ ...reopen, notifyCandidate: false })).toBeNull();
    expect(candidateEmailKind({ ...reopen, notifyCandidate: true })).toBe("stage");
    expect(
      candidateEmailKind({ ...reopen, notifyCandidate: true, toStageCandidateUpdatesEnabled: false }),
    ).toBeNull();
  });
});

describe("transitionApplications", () => {
  const WORKSPACE = "ws-1";

  function fakeDatabase(stage: { id: string; name: string; kind: string; jobId: string } | null) {
    const transaction = vi.fn();
    const database = {
      select: () => ({
        from: () => ({ where: () => ({ limit: async () => (stage ? [stage] : []) }) }),
      }),
      transaction,
    } as unknown as typeof db;
    return { database, transaction };
  }
  const actorOf = (authorize: TransitionActor["authorize"]): TransitionActor => ({
    userId: "user-1",
    authorize,
  });

  it("validates the id list before doing anything", async () => {
    const { database, transaction } = fakeDatabase(null);
    for (const applicationIds of [[], ["a", "a"], Array.from({ length: 101 }, (_, i) => `a${i}`)]) {
      await expect(
        transitionApplications({
          workspaceId: WORKSPACE,
          actor: actorOf(vi.fn()),
          applicationIds,
          transition: { kind: "hire" },
          database,
        }),
      ).rejects.toMatchObject({ code: "invalidTransition" });
    }
    expect(transaction).not.toHaveBeenCalled();
  });

  it("checks every application and starts no transaction when one is denied", async () => {
    const { database, transaction } = fakeDatabase(null);
    const authorize = vi.fn(async ({ applicationId }: { applicationId: string }) => {
      if (applicationId === "blocked") throw new TransitionError("permissionDenied");
    });
    await expect(
      transitionApplications({
        workspaceId: WORKSPACE,
        actor: actorOf(authorize),
        applicationIds: ["allowed", "blocked"],
        transition: { kind: "reject", rejection: { reasonCode: "other", sendEmail: false } },
        database,
      }),
    ).rejects.toMatchObject({ code: "permissionDenied" });
    expect(authorize).toHaveBeenCalledWith({ permission: "candidates:reject", kind: "reject", applicationId: "allowed" });
    expect(authorize).toHaveBeenCalledWith({ permission: "candidates:reject", kind: "reject", applicationId: "blocked" });
    expect(transaction).not.toHaveBeenCalled();
  });

  it("derives permission from the destination stage kind when a move is routed", async () => {
    const hiredStage = { id: "s-hired", name: "Joined", kind: "hired", jobId: "job" };
    const { database } = fakeDatabase(hiredStage);
    const authorize = vi.fn(async () => {
      throw new TransitionError("permissionDenied");
    });
    await expect(
      transitionApplications({
        workspaceId: WORKSPACE,
        actor: actorOf(authorize),
        applicationIds: ["a1"],
        transition: { kind: "move", toStageId: "s-hired", terminalDestination: "route" },
        database,
      }),
    ).rejects.toMatchObject({ code: "permissionDenied" });
    expect(authorize).toHaveBeenCalledWith({ permission: "candidates:edit", kind: "hire", applicationId: "a1" });
  });

  it("refuses a plain move into a rejected stage with the decision it needs, after the move permission", async () => {
    const stage = { id: "s-rej", name: "Not a fit", kind: "rejected", jobId: "job" };
    const { database, transaction } = fakeDatabase(stage);
    const authorize = vi.fn(async () => undefined);
    const error = await transitionApplications({
      workspaceId: WORKSPACE,
      actor: actorOf(authorize),
      applicationIds: ["a1"],
      transition: { kind: "move", toStageId: "s-rej" },
      database,
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "decisionRequired", decision: "rejected" });
    expect(authorize).toHaveBeenCalledWith({ permission: "candidates:move", kind: "move", applicationId: "a1" });
    expect(transaction).not.toHaveBeenCalled();
  });

  it("refuses a bulk hire of two applications of one candidate before writing anything", async () => {
    const rowOf = (id: string, candidateId: string, status: string) => ({
      application: { id, candidateId, status },
    });
    const rows = [rowOf("a1", "cand-1", "active"), rowOf("a2", "cand-1", "active")];
    const writes = vi.fn();
    // Any query chain: `.for("update")` is the lock, awaiting the chain is the read.
    const chain: Record<string, unknown> = {};
    for (const method of ["from", "innerJoin", "leftJoin", "where"]) chain[method] = () => chain;
    chain.orderBy = () => chain;
    chain.for = async () => rows.map(({ application }) => ({ id: application.id }));
    chain.then = (resolve: (value: unknown) => unknown) => resolve(rows);
    const tx = { select: () => chain, update: writes, insert: writes };
    const database = {
      select: () => chain,
      transaction: async (run: (tx: unknown) => Promise<unknown>) => run(tx),
    } as unknown as typeof db;

    await expect(
      transitionApplications({
        workspaceId: WORKSPACE,
        actor: actorOf(vi.fn(async () => undefined)),
        applicationIds: ["a1", "a2"],
        transition: { kind: "hire", withoutOfferReason: "Hired verbally" },
        database,
        retryOnConflict: false,
      }),
    ).rejects.toMatchObject({ code: "invalidTransition" });
    expect(writes).not.toHaveBeenCalled();
  });

  it("retries a lost race and surfaces the conflict when retries run out", async () => {
    const { database, transaction } = fakeDatabase(null);
    transaction.mockRejectedValue(new ConcurrencyConflictError());
    await expect(
      transitionApplications({
        workspaceId: WORKSPACE,
        actor: actorOf(vi.fn(async () => undefined)),
        applicationIds: ["a1"],
        transition: { kind: "hire" },
        database,
      }),
    ).rejects.toBeInstanceOf(ConcurrencyConflictError);
    expect(transaction).toHaveBeenCalledTimes(3);

    transaction.mockClear();
    await expect(
      transitionApplications({
        workspaceId: WORKSPACE,
        actor: actorOf(vi.fn(async () => undefined)),
        applicationIds: ["a1"],
        transition: { kind: "hire" },
        retryOnConflict: false,
        database,
      }),
    ).rejects.toBeInstanceOf(ConcurrencyConflictError);
    expect(transaction).toHaveBeenCalledTimes(1);
  });
});
