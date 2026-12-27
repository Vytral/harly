import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const mocks = vi.hoisted(() => ({
  requireCandidatePermission: vi.fn(),
  requirePermission: vi.fn(),
  requireJobPermission: vi.fn(),
}));

vi.mock("@harly/db", () => ({
  db: {},
  activityEvents: {},
  applications: {},
  candidates: {},
  candidateFiles: {},
  candidateNotes: {},
  candidateTags: {},
  jobStages: {},
  jobs: {},
  member: {},
  notifications: {},
  scorecards: {},
  mailMessages: {},
  mailThreads: {},
}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(),
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requireCandidatePermission: mocks.requireCandidatePermission,
  requirePermission: mocks.requirePermission,
  requireJobPermission: mocks.requireJobPermission,
}));
vi.mock("@/lib/ai/config", () => ({ getWorkspaceAiConfig: vi.fn() }));
vi.mock("@/lib/ai/surfaces/parse-resume", () => ({
  parseResumeStructured: vi.fn(),
}));
vi.mock("@/features/mailbox/compose-shared", () => ({
  composerAttachmentsSchema: () => z.array(z.unknown()).optional(),
  decodeComposerAttachments: vi.fn(),
  richBodyReact: vi.fn(),
}));
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: vi.fn() }));
vi.mock("@/lib/email", () => ({ getWorkspaceEmailSender: vi.fn() }));
vi.mock("@/lib/email/inbound-token", () => ({ getInboundReplyTo: vi.fn() }));
vi.mock("@/lib/email/outbox-processor", () => ({ enqueueEmailOutbox: vi.fn(), processEmailOutbox: vi.fn() }));
vi.mock("./bulk-email", () => ({ prepareBulkEmail: vi.fn() }));
vi.mock("@/lib/mail/canonical", () => ({ insertCanonicalMessage: vi.fn() }));
vi.mock("@/lib/mail/send-canonical-email", () => ({ sendCanonicalEmail: vi.fn() }));
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn() }));
vi.mock("@/server/events/emit", () => ({
  persistDomainEvent: vi.fn(),
  publishPersistedDomainEvents: vi.fn(),
}));
vi.mock("./service", () => ({ serializeCandidate: vi.fn() }));
vi.mock("./referrals/service", () => ({
  createReferralRecord: vi.fn(),
  serializeReferral: vi.fn(),
}));
vi.mock("@/features/pipeline/actions", () => ({ updateApplicationStatus: vi.fn() }));
vi.mock("@/features/applications/create-application", () => ({ createApplicationInTx: vi.fn() }));
vi.mock("./data", () => ({
  permanentlyDeleteCandidate: vi.fn(),
  restoreCandidate: vi.fn(),
  trashCandidate: vi.fn(),
  trashCandidates: vi.fn(),
  listCandidateDirectory: vi.fn(),
}));
vi.mock("@/lib/csv", () => ({ toSafeCsv: vi.fn((rows: string[][]) => rows.map((row) => row.join(",")).join("\n")) }));
vi.mock("@/lib/storage-validation", () => ({
  allowedResumeContentTypes: new Set(),
  maxResumeFileSize: 1,
  isWorkspaceStorageKey: vi.fn(),
}));
vi.mock("@/features/applications/resume-autofill", () => ({
  extractResumeAutofillFields: vi.fn(),
}));
vi.mock("@/lib/resume/extract-text", () => ({ extractResumeText: vi.fn() }));
vi.mock("@/lib/resume/storage-key", () => ({ resumeKeyFromUrl: vi.fn() }));
vi.mock("./create-candidate-errors", () => ({ isCandidateEmailConflict: vi.fn() }));
vi.mock("@/lib/storage", () => ({ storage: {} }));
vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));
vi.mock("./deletion-jobs", () => ({
  enqueueCandidateDeletionJob: vi.fn(),
  markCandidateDeletionBlocked: vi.fn(),
  markCandidateDeletionCompleted: vi.fn(),
  markCandidateDeletionFailed: vi.fn(),
  requeueCandidateDeletionJob: vi.fn(),
  startCandidateDeletionJob: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import {
  bulkTrashCandidatesAction,
  bulkUpdateCandidateStatusAction,
  exportCandidateDirectoryAction,
  generateEmailDraftAction,
  rejectApplicationsAction,
  refineScorecardTextAction,
  suggestScorecardAttributesAction,
} from "./actions";
import { listCandidateDirectory } from "./data";

vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

describe("candidate AI authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireCandidatePermission.mockRejectedValue(
      new Error("You do not have access to this candidate."),
    );
  });

  it("authorizes the candidate before generating an email draft", async () => {
    await expect(
      generateEmailDraftAction({ candidateId: "candidate-1", type: "followup" }),
    ).rejects.toThrow("You do not have access to this candidate.");
    expect(mocks.requireCandidatePermission).toHaveBeenCalledWith(
      "collab:write",
      "candidate-1",
    );
  });

  it("authorizes the candidate before refining scorecard text", async () => {
    await expect(
      refineScorecardTextAction({ comment: "Private note", candidateId: "candidate-1" }),
    ).rejects.toThrow("You do not have access to this candidate.");
    expect(mocks.requireCandidatePermission).toHaveBeenCalledWith(
      "collab:write",
      "candidate-1",
    );
  });

  it("authorizes the candidate before suggesting scorecard attributes", async () => {
    await expect(
      suggestScorecardAttributesAction({ candidateId: "candidate-1" }),
    ).rejects.toThrow("You do not have access to this candidate.");
    expect(mocks.requireCandidatePermission).toHaveBeenCalledWith(
      "collab:write",
      "candidate-1",
    );
  });
});

describe("candidate reject, delete and export permissions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockRejectedValue(new Error("denied"));
  });

  it("rejecting needs candidates:reject", async () => {
    await expect(
      rejectApplicationsAction({
        applicationIds: ["00000000-0000-4000-8000-000000000001"],
        reasonCode: "other",
        sendEmail: false,
      } as never),
    ).rejects.toThrow("denied");
    expect(mocks.requirePermission).toHaveBeenCalledWith("candidates:reject");
  });

  it("a bulk status change to rejected needs candidates:reject, other statuses candidates:edit", async () => {
    const ids = ["00000000-0000-4000-8000-000000000001"];
    await expect(
      bulkUpdateCandidateStatusAction({ applicationIds: ids, status: "rejected" }),
    ).rejects.toThrow("denied");
    expect(mocks.requirePermission).toHaveBeenLastCalledWith("candidates:reject");

    await expect(
      bulkUpdateCandidateStatusAction({ applicationIds: ids, status: "hired" }),
    ).rejects.toThrow("denied");
    expect(mocks.requirePermission).toHaveBeenLastCalledWith("candidates:edit");
  });

  it("moving candidates to the trash needs candidates:delete", async () => {
    await expect(bulkTrashCandidatesAction(["candidate-1"])).rejects.toThrow(
      "denied",
    );
    expect(mocks.requirePermission).toHaveBeenCalledWith("candidates:delete");
  });

  it("exporting the directory needs candidates:export, not just candidates:view", async () => {
    await expect(exportCandidateDirectoryAction({})).rejects.toThrow("denied");
    expect(mocks.requirePermission).toHaveBeenCalledWith("candidates:export");
    expect(mocks.requirePermission).not.toHaveBeenCalledWith("candidates:view");
  });

  it("exports with every filter the directory shows, including mine and no movement", async () => {
    mocks.requirePermission.mockResolvedValueOnce({ organization: { id: "ws" }, user: { id: "u", email: "u@example.test" } });
    vi.mocked(listCandidateDirectory).mockResolvedValue({ rows: [], total: 0, page: 1, pageSize: 100, hasNextPage: false });

    await expect(exportCandidateDirectoryAction({ mine: true, overSla: true, tag: "vip" })).resolves.toMatchObject({ success: true });

    expect(listCandidateDirectory).toHaveBeenCalledWith(expect.objectContaining({ mine: true, overSla: true, tag: "vip" }));
  });

  it("keeps the team's tags in the authorized export, unlike the candidate's own download", async () => {
    mocks.requirePermission.mockResolvedValueOnce({ organization: { id: "ws" }, user: { id: "u", email: "u@example.test" } });
    const row = { fullName: "Casey Doe", email: "casey@example.test", tags: ["not a fit", "remote"], latestApplication: null };
    vi.mocked(listCandidateDirectory).mockResolvedValue({ rows: [row], total: 1, page: 1, pageSize: 100, hasNextPage: false } as never);

    const result = await exportCandidateDirectoryAction({});

    expect(result).toMatchObject({ success: true, csv: expect.stringContaining("not a fit; remote") });
  });
});
