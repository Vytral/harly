import { describe, expect, it, vi } from "vitest";

vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/features/pipeline/emails", () => ({
  sendPipelineEmails: vi.fn(async () => ({ queued: 0, sent: 0, failed: 0 })),
}));

import type { db } from "@harly/db";

import { resolveRejectionEmail, resolveStageEmail } from "@/features/comms/policy";
import { ConcurrencyConflictError } from "@/lib/concurrent";

import {
  TransitionError,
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

// The cases of the 0.6.4 rule, now asked of the policy every transition goes through.
describe("candidate email of a workspace with no rule", () => {
  const move = {
    mode: "legacy" as const,
    surface: "api" as const,
    choice: "default" as const,
    hasAddress: true,
    stageEnabled: true,
    previousStatus: "active" as const,
    fromOrder: 1,
    toOrder: 3,
    offerPending: false,
  };
  const sends = (input: Partial<Parameters<typeof resolveStageEmail>[0]> = {}) =>
    resolveStageEmail({ ...move, ...input }).send;

  it("emails a forward move into a stage with updates on", () => {
    expect(sends()).toBe(true);
  });

  it("never says 'moving forward' on a backward or same-position move, even when asked", () => {
    expect(sends({ fromOrder: 4, toOrder: 2 })).toBe(false);
    expect(sends({ fromOrder: 3, toOrder: 3 })).toBe(false);
    expect(sends({ fromOrder: 4, toOrder: 2, choice: "send" })).toBe(false);
  });

  it("stays silent when the origin position is unknown", () => {
    expect(sends({ fromOrder: null })).toBe(false);
  });

  it("respects the per-stage toggle and the caller's choice", () => {
    expect(sends({ stageEnabled: false, choice: "send" })).toBe(false);
    expect(sends({ choice: "send" })).toBe(true);
    expect(sends({ choice: "skip" })).toBe(false);
  });

  it("emails a rejection only when the decision says so, and only for a new rejection", () => {
    const reject = {
      surface: "dashboard" as const,
      choice: "send" as const,
      hasAddress: true,
      previousStatus: "active" as const,
      mode: "legacy" as const,
      viaMove: false,
    };
    expect(resolveRejectionEmail(reject).send).toBe(true);
    expect(resolveRejectionEmail({ ...reject, choice: "skip" }).send).toBe(false);
    expect(resolveRejectionEmail({ ...reject, previousStatus: "rejected" }).send).toBe(false);
  });

  it("emails a reactivation only on request, and still respects the stage toggle", () => {
    const reopen = { previousStatus: "rejected" as const, fromOrder: 9, toOrder: 2 };
    expect(sends(reopen)).toBe(false);
    expect(sends({ ...reopen, choice: "skip" })).toBe(false);
    expect(sends({ ...reopen, choice: "send" })).toBe(true);
    expect(sends({ ...reopen, choice: "send", stageEnabled: false })).toBe(false);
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
