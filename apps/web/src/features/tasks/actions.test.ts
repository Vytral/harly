import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  assertTaskReferences: vi.fn(),
  dbTransaction: vi.fn(),
}));

vi.mock("@harly/db", () => ({
  db: {
    select: vi.fn(() => ({
      from: () => ({
        where: () => ({
          limit: async () => [
            {
              ownerId: "u1",
              candidateId: null,
              applicationId: null,
              jobId: null,
              interviewId: null,
            },
          ],
        }),
      }),
    })),
    transaction: mocks.dbTransaction,
    insert: vi.fn(() => ({ values: () => ({ returning: async () => [{ id: "x" }] }) })),
    update: vi.fn(() => ({
      set: () => ({ where: () => ({ returning: async () => [{ id: "x", ownerId: "u1" }] }) }),
    })),
    delete: vi.fn(() => ({ where: () => ({ returning: async () => [{ id: "x" }] }) })),
  },
  tasks: {},
  activityEvents: {},
  notifications: {},
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: mocks.requirePermission,
  getRolePolicy: vi.fn(async () => ({
    permissions: ["tasks:write"],
    scope: { jobAccess: "all", departments: [], regions: [] },
  })),
  requireApplicationPermission: vi.fn(async () => undefined),
  requireCandidatePermission: vi.fn(async () => undefined),
  requireInterviewPermission: vi.fn(async () => undefined),
  requireJobPermission: vi.fn(async () => undefined),
}));
vi.mock("./service", () => ({
  assertTaskReferences: mocks.assertTaskReferences,
  TaskMessageError: class TaskMessageError extends Error {
    readonly key: string;
    constructor(key: string, message: string) {
      super(message);
      this.key = key;
    }
  },
}));
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ error: vi.fn() }),
}));
vi.mock("@/features/comms/notify", () => ({ notify: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/webhooks/emit", () => ({
  emitWebhookEvent: vi.fn(),
  webhookOptionsAfterPersist: vi.fn((event: { eventId: string; actorId?: string }) => ({
    skipDomainEvent: true,
    eventId: event.eventId,
    actorId: event.actorId,
  })),
}));

import { createTask, deleteTask, updateTask } from "./actions";
import { TaskMessageError } from "./service";

vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

describe("Tasks actions , RBAC (F2-04 / readiness)", () => {
  beforeEach(() => {
    mocks.assertTaskReferences.mockResolvedValue(undefined);
    mocks.requirePermission.mockResolvedValue({
      organization: { id: "ws-1" },
      user: { id: "u1", name: "U" },
    });
    mocks.dbTransaction.mockImplementation(async (callback) =>
      callback({
        insert: vi.fn(() => ({
          values: () => ({ returning: async () => [{ id: "x" }] }),
        })),
        update: vi.fn(() => ({
          set: () => ({
            where: () => ({ returning: async () => [{ id: "x", ownerId: "u1" }] }),
          }),
        })),
      }),
    );
  });

  it.each([
    ["createTask", () => createTask({ title: "T", ownerId: "u2" })],
    ["updateTask", () => updateTask({ taskId: "55555555-5555-4555-8555-555555555555", title: "T2" })],
    ["deleteTask", () => deleteTask("x")],
  ])("%s requires tasks:write", async (_name, run) => {
    await run();
    expect(mocks.requirePermission).toHaveBeenCalledWith("tasks:write");
  });

  it("blocks the action when the caller lacks permission", async () => {
    mocks.requirePermission.mockRejectedValue(new Error("no permission"));
    const result = await createTask({ title: "T", ownerId: "u2" });
    expect(result.success).toBe(false);
  });

  it("validates the owner and every linked record before creating a task", async () => {
    await createTask({
      title: "T",
      ownerId: "u2",
      candidateId: "11111111-1111-4111-8111-111111111111",
      applicationId: "22222222-2222-4222-8222-222222222222",
      jobId: "33333333-3333-4333-8333-333333333333",
      interviewId: "44444444-4444-4444-8444-444444444444",
    });

    expect(mocks.assertTaskReferences).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      ownerId: "u2",
      links: {
        candidateId: "11111111-1111-4111-8111-111111111111",
        applicationId: "22222222-2222-4222-8222-222222222222",
        jobId: "33333333-3333-4333-8333-333333333333",
        interviewId: "44444444-4444-4444-8444-444444444444",
      },
    });
  });

  it("returns the validation error instead of attempting a task insert", async () => {
    mocks.assertTaskReferences.mockRejectedValue(
      new TaskMessageError(
        "candidateNotInWorkspace",
        "Candidate does not belong to this workspace.",
      ),
    );

    const result = await createTask({ title: "T", ownerId: "u2" });

    expect(result).toEqual({
      success: false,
      error: "Candidate does not belong to this workspace.",
    });
  });

  it("validates a reassigned owner before updating the task", async () => {
    mocks.assertTaskReferences.mockRejectedValue(
      new TaskMessageError(
        "ownerNotMember",
        "Task owner must be a member of this workspace.",
      ),
    );

    const result = await updateTask({
      taskId: "55555555-5555-4555-8555-555555555555",
      ownerId: "outside-workspace-user",
    });

    expect(result).toEqual({
      success: false,
      error: "Task owner must be a member of this workspace.",
    });
  });
});
