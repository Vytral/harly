import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  recipients: vi.fn(),
  createNotification: vi.fn(),
}));

vi.mock("@/server/notify/inbox", () => ({ createNotification: mocks.createNotification }));
vi.mock("@/lib/email/outbox-processor", () => ({ enqueueEmailOutbox: vi.fn() }));
vi.mock("@/lib/cal/config", () => ({ getWorkspaceCalStatus: vi.fn() }));
vi.mock("@/features/candidates/deletion-jobs", () => ({ queueCandidateErasureForWorkflow: vi.fn() }));
vi.mock("@/features/candidates/mention-visibility", () => ({ candidateMentionRecipients: mocks.recipients }));

import { ACTION_REGISTRY, type ActionContext } from "./registry";

/** Every select resolves to a member row, a candidate row or an empty list. */
function database() {
  const chain: Record<string, unknown> = {};
  for (const name of ["from", "where", "innerJoin", "leftJoin", "orderBy"]) chain[name] = () => chain;
  chain.limit = async () => [{ userId: "member-1", name: "Acme", email: "c@example.test", firstName: "Ada", lastName: "Lovelace" }];
  return { select: () => chain } as never;
}

function ctx(candidateId: string | null): ActionContext {
  return {
    database: database(),
    workspaceId: "workspace-1",
    actorUserId: "actor-1",
    triggerEvent: "application.created",
    triggerPayload: {},
    target: { applicationId: null, candidateId, jobId: null, interviewId: null, offerId: null },
    effectKey: "workflow:alert",
    runId: "run-1",
    signal: new AbortController().signal,
  };
}

const input = { title: "New: {{candidate_full_name}}", body: "Details", recipientUserId: "member-1" };

describe("send_in_app_alert recipient access", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createNotification.mockResolvedValue(undefined);
  });

  it("refuses a recipient whose role cannot open the candidate and notifies nobody", async () => {
    mocks.recipients.mockResolvedValue(new Set());
    const result = await ACTION_REGISTRY.send_in_app_alert!.run(input, ctx("cand-1"));

    expect(result).toMatchObject({ success: false, errorCode: "ALERT_RECIPIENT_NO_ACCESS" });
    expect(mocks.createNotification).not.toHaveBeenCalled();
  });

  it("notifies a recipient who can open the candidate", async () => {
    mocks.recipients.mockResolvedValue(new Set(["member-1"]));
    const result = await ACTION_REGISTRY.send_in_app_alert!.run(input, ctx("cand-1"));

    expect(result.success).toBe(true);
    expect(mocks.createNotification).toHaveBeenCalledTimes(1);
  });

  it("does not need a candidate check when the run has no candidate", async () => {
    const result = await ACTION_REGISTRY.send_in_app_alert!.run(input, ctx(null));

    expect(result.success).toBe(true);
    expect(mocks.recipients).not.toHaveBeenCalled();
  });
});
