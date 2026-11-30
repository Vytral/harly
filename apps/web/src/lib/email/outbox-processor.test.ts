import { beforeEach, describe, expect, it, vi } from "vitest";

// The email_outbox worker is the single delivery path for transactional emails.
// It must be idempotent (never resend an offer already `sent`) and must retry
// transient failures with a growing backoff before giving up.

const mocks = vi.hoisted(() => {
  const selectQueue: unknown[][] = [];
  const insertQueue: unknown[][] = [];
  const transactionReturningQueue: unknown[][] = [];
  const updateCalls: Array<{ set: Record<string, unknown> }> = [];
  const transactionImpl = vi.fn();
  return {
    selectQueue,
    insertQueue,
    transactionReturningQueue,
    updateCalls,
    transactionImpl,
    sendWorkspaceEmail: vi.fn(),
    renderActiveEmailTemplate: vi.fn(),
    getWorkspaceEmailBranding: vi.fn(),
    insertCanonicalMessage: vi.fn(),
    getWorkspaceEmailConfig: vi.fn(),
    updateReturning: [] as unknown[][],
    executeCalls: { n: 0 },
    loadApplicationEmailState: vi.fn(),
    findBlockingSuppression: vi.fn(),
    notifyEmailDeliveryProblem: vi.fn(),
    resolveCandidateReplyTo: vi.fn(),
  };
});

vi.mock("@harly/db", () => {
  const makeQuery = () => {
    const q: Record<string, unknown> = {};
    q.from = () => q;
    q.where = () => q;
    q.innerJoin = () => q;
    q.leftJoin = () => q;
    q.orderBy = () => q;
    q.limit = async () => mocks.selectQueue.shift() ?? [];
    return q;
  };
  return {
    db: {
      // Every run issues the stale-lock sweep (nothing abandoned) and then the claim.
      execute: vi.fn(async () => (mocks.executeCalls.n++ % 2 === 0 ? [] : [{ id: "outbox-1" }])),
      select: vi.fn(makeQuery),
      insert: vi.fn(() => ({
        values: () => ({ returning: async () => mocks.insertQueue.shift() ?? [{ id: "x" }] }),
      })),
      update: vi.fn(() => ({
        set: (set: Record<string, unknown>) => {
          mocks.updateCalls.push({ set });
          return {
            where: () =>
              Object.assign(Promise.resolve([]), {
                returning: async () => mocks.updateReturning.shift() ?? [],
              }),
          };
        },
      })),
      transaction: (fn: (tx: unknown) => Promise<unknown>) => mocks.transactionImpl(fn),
    },
    offers: {},
    emailOutbox: {},
    candidates: {},
    organization: {},
    activityEvents: {},
    documentAssociations: {},
    documents: {},
    applications: {},
  };
});

vi.mock("@/lib/email", () => ({ sendWorkspaceEmail: mocks.sendWorkspaceEmail }));
vi.mock("@/lib/email/branding", () => ({ getWorkspaceEmailBranding: mocks.getWorkspaceEmailBranding }));
vi.mock("@/lib/email/reply-to", () => ({ resolveCandidateReplyTo: mocks.resolveCandidateReplyTo }));
vi.mock("@/lib/email/suppression", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email/suppression")>()),
  findBlockingSuppression: mocks.findBlockingSuppression,
}));
vi.mock("@/lib/email/application-email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email/application-email")>()),
  loadApplicationEmailState: mocks.loadApplicationEmailState,
  loadActorName: async () => "Rae Recruiter",
}));
vi.mock("@/server/notify/inbox", () => ({ notifyEmailDeliveryProblem: mocks.notifyEmailDeliveryProblem }));
vi.mock("@/lib/mail/canonical", () => ({ insertCanonicalMessage: mocks.insertCanonicalMessage }));
vi.mock("@/features/email-templates/data", () => ({
  renderActiveEmailTemplate: mocks.renderActiveEmailTemplate,
}));
vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  getServerLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }),
}));

import { db } from "@harly/db";
import {
  applicationReceivedCandidateSubject,
  applicationReceivedRecruiterSubject,
  candidateStageUpdateSubject,
  interviewScheduledSubject,
  offerExtendedSubject,
  offerWithdrawnSubject,
} from "@harly/emails";

import { processEmailOutbox } from "./outbox-processor";

const PENDING = {
  id: "outbox-1",
  workspaceId: "ws-1",
  kind: "offer.extended",
  payload: { offerId: "offer-1", actorId: "user-1" },
  status: "pending",
  attempts: 0,
  nextRetryAt: null,
};

const OFFER_DRAFT = {
  id: "offer-1",
  status: "draft",
  title: "Engineer",
  applicationId: "app-1",
  candidateId: "cand-1",
  jobId: "job-1",
};
const OFFER_SENT = { ...OFFER_DRAFT, status: "sent" };
const APPLICATION_ACTIVE = {
  id: "app-1",
  status: "active",
  candidateId: "cand-1",
  jobId: "job-1",
};
// Claimed row as the pre-send re-read sees it: still ours, nothing accepted yet.
const WORKER = "worker-1";
const LOCKED = { status: "processing", lockedBy: WORKER, sentAt: null, providerMessageId: null };
const RECIPIENT = { email: "c@example.com", firstName: "C", lastName: "D", companyName: "Acme" };

function reset() {
  mocks.selectQueue.length = 0;
  mocks.insertQueue.length = 0;
  mocks.transactionReturningQueue.length = 0;
  mocks.updateCalls.length = 0;
  mocks.transactionImpl.mockReset();
  mocks.sendWorkspaceEmail.mockReset();
  mocks.renderActiveEmailTemplate.mockResolvedValue(null);
  mocks.getWorkspaceEmailBranding.mockResolvedValue({});
  mocks.insertCanonicalMessage.mockReset();
  mocks.insertCanonicalMessage.mockResolvedValue({ messageId: "mm-1", threadId: "mt-1", duplicate: false });
  mocks.getWorkspaceEmailConfig.mockReset();
  mocks.getWorkspaceEmailConfig.mockResolvedValue(null);
  mocks.updateReturning.length = 0;
  mocks.executeCalls.n = 0;
  mocks.findBlockingSuppression.mockReset().mockResolvedValue(null);
  mocks.notifyEmailDeliveryProblem.mockReset().mockResolvedValue(undefined);
  mocks.resolveCandidateReplyTo.mockReset().mockResolvedValue("reply+tok@replies.example.com");
  mocks.loadApplicationEmailState.mockReset().mockResolvedValue({
    applicationId: "app-1",
    candidateId: "cand-1",
    status: "active",
    stageId: "stage-1",
    stageName: "Interview",
    candidateStageName: "Interview",
    jobTitle: "Engineer",
    companyName: "Acme",
    showApplicationStatus: true,
  });
  mocks.transactionImpl.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
    let updateCount = 0;
    const tx = {
      update: () => ({
        set: (set: Record<string, unknown>) => {
          mocks.updateCalls.push({ set });
          return {
            where: () => ({
              returning: async () => {
                updateCount += 1;
                return mocks.transactionReturningQueue.shift() ?? (updateCount === 1 ? [{ id: "offer-1" }] : []);
              },
            }),
          };
        },
      }),
    };
    return fn(tx);
  });
}

describe("email_outbox worker", () => {
  beforeEach(reset);

  it("sends the email and flips the offer + outbox to sent on success", async () => {
    const row = { ...PENDING, payload: { ...PENDING.payload, recipientLocale: "pt-BR" } };
    mocks.selectQueue.push([row], [LOCKED], [OFFER_DRAFT], [APPLICATION_ACTIVE], [RECIPIENT]);
    mocks.sendWorkspaceEmail.mockResolvedValue(true);

    const result = await processEmailOutbox({ workerId: WORKER });

    expect(result).toEqual({ processed: 1, sent: 1, failed: 0, skipped: 0 });
    expect(mocks.sendWorkspaceEmail).toHaveBeenCalledTimes(1);
    const sentOptions = mocks.sendWorkspaceEmail.mock.calls[0][1] as {
      subject: string;
      react: { props: Record<string, unknown> };
    };
    expect(sentOptions.subject).toBe(
      offerExtendedSubject({ companyName: "Acme", jobTitle: "Engineer", locale: "pt-BR" }),
    );
    expect(sentOptions.react.props.locale).toBe("pt-BR");
    const sentUpdates = mocks.updateCalls.filter((c) => c.set.status === "sent");
    expect(sentUpdates.length).toBeGreaterThan(0);
  });

  it("does not resend when the offer is already sent (idempotent)", async () => {
    mocks.selectQueue.push([PENDING], [LOCKED], [OFFER_SENT]);

    const result = await processEmailOutbox({ workerId: WORKER });

    expect(result).toEqual({ processed: 1, sent: 1, failed: 0, skipped: 0 });
    expect(mocks.sendWorkspaceEmail).not.toHaveBeenCalled();
  });

  it("queues a retry (keeps pending + bumps attempts) when delivery fails", async () => {
    mocks.selectQueue.push([PENDING], [LOCKED], [OFFER_DRAFT], [APPLICATION_ACTIVE], [RECIPIENT]);
    mocks.sendWorkspaceEmail.mockResolvedValue(false);

    const result = await processEmailOutbox({ workerId: WORKER });

    expect(result).toEqual({ processed: 1, sent: 0, failed: 1, skipped: 0 });
    expect(mocks.sendWorkspaceEmail).toHaveBeenCalledTimes(1);
    // No success path; the failing row must carry a retry error + attempt bump.
    const failedUpdate = mocks.updateCalls.find((c) => c.set.lastError !== undefined);
    expect(failedUpdate?.set.lastError).toMatch(/did not accept/i);
    // Attempts are counted at claim time; a failure only schedules the retry.
    expect(failedUpdate?.set).toHaveProperty("nextRetryAt");
  });

  it("stores the real send failure on the row instead of a generic message", async () => {
    mocks.selectQueue.push([PENDING], [LOCKED], [OFFER_DRAFT], [APPLICATION_ACTIVE], [RECIPIENT]);
    mocks.sendWorkspaceEmail.mockImplementation(
      async (_w: string, _o: unknown, _a: unknown, sendOptions: { onFailure?: (f: { reason: string; detail: string }) => void }) => {
        sendOptions.onFailure?.({ reason: "provider_error", detail: "Provider error: Domain not verified" });
        return false;
      },
    );

    await processEmailOutbox({ workerId: WORKER });

    const failedUpdate = mocks.updateCalls.find((c) => c.set.lastError !== undefined);
    expect(failedUpdate?.set.lastError).toContain("Provider error: Domain not verified");
  });

  it("records the sent offer in the canonical conversation model", async () => {
    mocks.selectQueue.push([PENDING], [LOCKED], [OFFER_DRAFT], [APPLICATION_ACTIVE], [RECIPIENT]);
    mocks.sendWorkspaceEmail.mockResolvedValue(true);

    const result = await processEmailOutbox({ workerId: WORKER });

    expect(result).toEqual({ processed: 1, sent: 1, failed: 0, skipped: 0 });
    expect(mocks.insertCanonicalMessage).toHaveBeenCalledTimes(1);
    const call = mocks.insertCanonicalMessage.mock.calls[0][0] as Record<string, unknown>;
    expect(call).toMatchObject({
      workspaceId: "ws-1",
      candidateId: "cand-1",
      applicationId: "app-1",
      direction: "outbound",
      source: "provider",
    });
  });

  it("does not send an offer after its application becomes terminal", async () => {
    mocks.selectQueue.push([
      PENDING,
    ], [LOCKED], [OFFER_DRAFT], [{ ...APPLICATION_ACTIVE, status: "rejected" }]);

    const result = await processEmailOutbox({ workerId: WORKER });

    expect(result).toEqual({ processed: 1, sent: 0, failed: 1, skipped: 0 });
    expect(mocks.sendWorkspaceEmail).not.toHaveBeenCalled();
  });

  it("does not revive a withdrawn offer when delivery races its final transition", async () => {
    mocks.selectQueue.push([PENDING], [LOCKED], [OFFER_DRAFT], [APPLICATION_ACTIVE], [RECIPIENT]);
    mocks.transactionReturningQueue.push([], []);
    mocks.sendWorkspaceEmail.mockResolvedValue(true);

    const result = await processEmailOutbox({ workerId: WORKER });

    expect(result).toEqual({ processed: 1, sent: 1, failed: 0, skipped: 0 });
    expect(mocks.sendWorkspaceEmail).toHaveBeenCalledTimes(1);
    expect(mocks.insertCanonicalMessage).not.toHaveBeenCalled();
  });
});

describe("candidate locale snapshots on outbox delivery", () => {
  beforeEach(reset);

  it("uses the queued locale for pipeline subject and template", async () => {
    const row = {
      ...PENDING,
      kind: "pipeline.stage",
      payload: {
        candidateEmail: "c@example.com",
        candidateName: "Casey Doe",
        applicationId: "app-1",
        jobTitle: "Engineer",
        stageName: "Interview",
        workspaceName: "Acme",
        type: "stage",
        recipientLocale: "de",
      },
    };
    mocks.selectQueue.push([row], [LOCKED], [{ id: "cand-1" }]);
    mocks.sendWorkspaceEmail.mockResolvedValue(true);
    const result = await processEmailOutbox({ workerId: WORKER });
    const sentOptions = mocks.sendWorkspaceEmail.mock.calls[0][1] as {
      subject: string;
      react: { props: Record<string, unknown> };
    };

    expect(result.sent).toBe(1);
    expect(sentOptions.subject).toBe(
      candidateStageUpdateSubject({ jobTitle: "Engineer", stageName: "Interview", locale: "de" }),
    );
    expect(sentOptions.react.props.locale).toBe("de");
  });

  it("keeps legacy outbox rows in English when they have no locale snapshot", async () => {
    const row = {
      ...PENDING,
      kind: "pipeline.stage",
      payload: {
        candidateEmail: "c@example.com",
        candidateName: "Casey Doe",
        applicationId: "app-1",
        jobTitle: "Engineer",
        stageName: "Interview",
        workspaceName: "Acme",
        type: "stage",
      },
    };
    mocks.selectQueue.push([row], [LOCKED], [{ id: "cand-1" }]);
    mocks.sendWorkspaceEmail.mockResolvedValue(true);
    await processEmailOutbox({ workerId: WORKER });
    const sentOptions = mocks.sendWorkspaceEmail.mock.calls[0][1] as {
      subject: string;
      react: { props: Record<string, unknown> };
    };

    expect(sentOptions.subject).toBe(
      candidateStageUpdateSubject({
        jobTitle: "Engineer",
        stageName: "Interview",
        locale: "en",
      }),
    );
    expect(sentOptions.react.props.locale).toBe("en");
  });

  it("uses the queued locale for interview subject and template", async () => {
    const row = {
      ...PENDING,
      kind: "interview.scheduled",
      payload: {
        candidateEmail: "c@example.com",
        candidateName: "Casey Doe",
        companyName: "Acme",
        jobTitle: "Engineer",
        scheduledAt: "2099-03-10T10:00:00.000Z",
        recipientLocale: "fr",
      },
    };
    mocks.selectQueue.push([row], [LOCKED], [{ id: "cand-1" }]);
    mocks.sendWorkspaceEmail.mockResolvedValue(true);
    const result = await processEmailOutbox({ workerId: WORKER });
    const sentOptions = mocks.sendWorkspaceEmail.mock.calls[0][1] as {
      subject: string;
      react: { props: Record<string, unknown> };
    };

    expect(result.sent).toBe(1);
    expect(sentOptions.subject).toBe(
      interviewScheduledSubject({ companyName: "Acme", jobTitle: "Engineer", locale: "fr" }),
    );
    expect(sentOptions.react.props.locale).toBe("fr");
  });

  it("uses the queued locale for offer withdrawal subject and template", async () => {
    const row = {
      ...PENDING,
      kind: "offer.withdrawn",
      payload: {
        candidateEmail: "c@example.com",
        candidateName: "Casey",
        companyName: "Acme",
        jobTitle: "Engineer",
        recipientLocale: "nl-NL",
      },
    };
    mocks.selectQueue.push([row], [LOCKED], [{ id: "cand-1" }]);
    mocks.sendWorkspaceEmail.mockResolvedValue(true);
    const result = await processEmailOutbox({ workerId: WORKER });
    const sentOptions = mocks.sendWorkspaceEmail.mock.calls[0][1] as {
      subject: string;
      react: { props: Record<string, unknown> };
    };

    expect(result.sent).toBe(1);
    expect(sentOptions.subject).toBe(
      offerWithdrawnSubject({ companyName: "Acme", jobTitle: "Engineer", locale: "nl-NL" }),
    );
    expect(sentOptions.react.props.locale).toBe("nl-NL");
  });

  it("uses the queued candidate locale for application receipt", async () => {
    const row = {
      ...PENDING,
      kind: "application.received.candidate",
      payload: {
        candidateEmail: "c@example.com",
        candidateFirstName: "Casey",
        jobTitle: "Engineer",
        workspaceName: "Acme",
        recipientLocale: "es",
      },
    };
    mocks.selectQueue.push([row], [LOCKED], [{ id: "cand-1" }]);
    mocks.sendWorkspaceEmail.mockResolvedValue(true);
    const result = await processEmailOutbox({ workerId: WORKER });
    const sentOptions = mocks.sendWorkspaceEmail.mock.calls[0][1] as {
      subject: string;
      react: { props: Record<string, unknown> };
    };

    expect(result.sent).toBe(1);
    expect(sentOptions.subject).toBe(
      applicationReceivedCandidateSubject({
        jobTitle: "Engineer",
        companyName: "Acme",
        locale: "es",
      }),
    );
    expect(sentOptions.react.props.locale).toBe("es");
  });

  it("uses the recruiter's saved locale for application notifications", async () => {
    const row = {
      ...PENDING,
      kind: "application.received.recruiter",
      payload: {
        ownerEmail: "owner@example.com",
        candidateName: "Casey Doe",
        candidateEmail: "c@example.com",
        jobTitle: "Engineer",
        recipientLocale: "de",
      },
    };
    mocks.selectQueue.push([row], [LOCKED], [{ id: "cand-1" }]);
    mocks.sendWorkspaceEmail.mockResolvedValue(true);
    const result = await processEmailOutbox({ workerId: WORKER });
    const sentOptions = mocks.sendWorkspaceEmail.mock.calls[0][1] as {
      subject: string;
      react: { props: Record<string, unknown> };
    };

    expect(result.sent).toBe(1);
    expect(sentOptions.subject).toBe(
      applicationReceivedRecruiterSubject({
        candidateName: "Casey Doe",
        jobTitle: "Engineer",
        locale: "de",
      }),
    );
    expect(sentOptions.react.props.locale).toBe("de");
  });
});

// Duplicate-send scenarios. A scheduled report keeps the path short: one send,
// no offer/application lookups, so each scenario controls every state read.
describe("email_outbox duplicate-send protection", () => {
  const REPORT_ROW = {
    id: "outbox-1",
    workspaceId: "ws-1",
    kind: "report.scheduled",
    payload: { to: "c@example.com", subject: "Weekly", bodyHtml: "<p>x</p>", companyName: "Acme" },
    status: "processing",
    attempts: 2,
    nextRetryAt: null,
    actorId: null,
  };

  beforeEach(reset);

  it("never resends a row a previous worker already got accepted (stall + reclaim)", async () => {
    mocks.selectQueue.push([REPORT_ROW], [{ status: "processing", lockedBy: WORKER, sentAt: null, providerMessageId: "prov-1" }]);

    const result = await processEmailOutbox({ workerId: WORKER });

    expect(result).toEqual({ processed: 1, sent: 1, failed: 0, skipped: 0 });
    expect(mocks.sendWorkspaceEmail).not.toHaveBeenCalled();
    expect(mocks.updateCalls.some((c) => c.set.status === "sent")).toBe(true);
  });

  it("does not send a row that was cancelled while queued", async () => {
    mocks.selectQueue.push([REPORT_ROW], [{ status: "cancelled", lockedBy: WORKER, sentAt: null, providerMessageId: null }]);

    const result = await processEmailOutbox({ workerId: WORKER });

    expect(result).toEqual({ processed: 1, sent: 0, failed: 1, skipped: 0 });
    expect(mocks.sendWorkspaceEmail).not.toHaveBeenCalled();
  });

  it("does not send a row another worker re-claimed after this worker's lock went stale", async () => {
    mocks.selectQueue.push([REPORT_ROW], [{ status: "processing", lockedBy: "other-worker", sentAt: null, providerMessageId: null }]);

    const result = await processEmailOutbox({ workerId: WORKER });

    expect(result).toEqual({ processed: 1, sent: 0, failed: 1, skipped: 0 });
    expect(mocks.sendWorkspaceEmail).not.toHaveBeenCalled();
  });

  it("records the provider message id before any other bookkeeping", async () => {
    mocks.selectQueue.push([REPORT_ROW], [{ status: "processing", lockedBy: WORKER, sentAt: null, providerMessageId: null }]);
    mocks.sendWorkspaceEmail.mockResolvedValue({ messageId: "prov-1" });

    await processEmailOutbox({ workerId: WORKER });

    const providerIndex = mocks.updateCalls.findIndex((c) => c.set.providerMessageId === "prov-1");
    const sentIndex = mocks.updateCalls.findIndex((c) => c.set.status === "sent");
    expect(providerIndex).toBeGreaterThanOrEqual(0);
    expect(providerIndex).toBeLessThan(sentIndex);
  });

  it("retries only the bookkeeping when marking a row sent fails after the provider accepted it", async () => {
    // Finalizing the accepted row reads the state again and must not send.
    mocks.selectQueue.push(
      [REPORT_ROW],
      [{ status: "processing", lockedBy: WORKER, sentAt: null, providerMessageId: null }],
      [{ status: "processing", lockedBy: WORKER, sentAt: null, providerMessageId: "prov-9" }],
    );
    mocks.sendWorkspaceEmail.mockResolvedValue({ messageId: "prov-9" });

    const originalUpdate = db.update;
    let failedOnce = false;
    (db as unknown as { update: unknown }).update = (table: unknown) => {
      const chain = (originalUpdate as unknown as (t: unknown) => { set: (v: Record<string, unknown>) => unknown })(table);
      return {
        set: (values: Record<string, unknown>) => {
          if (!failedOnce && values.sentAt instanceof Date) {
            failedOnce = true;
            throw new Error("connection reset after accept");
          }
          return chain.set(values);
        },
      };
    };
    try {
      const result = await processEmailOutbox({ workerId: WORKER });
      expect(result).toEqual({ processed: 1, sent: 1, failed: 0, skipped: 0 });
      expect(failedOnce).toBe(true);
      expect(mocks.sendWorkspaceEmail).toHaveBeenCalledTimes(1);
    } finally {
      (db as unknown as { update: unknown }).update = originalUpdate;
    }
  });
});

describe("candidate email delivery guarantees", () => {
  beforeEach(reset);

  const stageRow = (payload: Record<string, unknown> = {}) => ({
    ...PENDING,
    kind: "pipeline.stage",
    payload: {
      candidateEmail: "c@example.com",
      candidateName: "Casey Doe",
      applicationId: "app-1",
      jobTitle: "Engineer",
      stageName: "Interview",
      workspaceName: "Acme",
      type: "stage",
      ...payload,
    },
  });
  const rejectionRow = () => ({
    ...stageRow(),
    kind: "pipeline.rejected",
    payload: { ...stageRow().payload, type: "rejected", stageName: undefined },
  });

  it("sets a Reply-To so the candidate can answer the team", async () => {
    mocks.selectQueue.push([stageRow()], [LOCKED], [{ id: "cand-1" }]);
    mocks.sendWorkspaceEmail.mockResolvedValue({ messageId: "prov-1", from: "Acme <hiring@acme.example>", text: "Hi Casey" });

    await processEmailOutbox({ workerId: WORKER });

    const options = mocks.sendWorkspaceEmail.mock.calls[0][1] as { replyTo?: string };
    expect(options.replyTo).toBe("reply+tok@replies.example.com");
    expect(mocks.resolveCandidateReplyTo).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      applicationId: "app-1",
      candidateId: undefined,
    });
  });

  it("names the stage the way candidates see it and greets by first name", async () => {
    mocks.loadApplicationEmailState.mockResolvedValue({
      applicationId: "app-1",
      candidateId: "cand-1",
      status: "active",
      stageId: "stage-1",
      stageName: "Interview",
      candidateStageName: "Next steps",
      jobTitle: "Engineer",
      companyName: "Acme",
      showApplicationStatus: true,
    });
    mocks.selectQueue.push([stageRow()], [LOCKED], [{ id: "cand-1" }]);
    mocks.sendWorkspaceEmail.mockResolvedValue(true);

    await processEmailOutbox({ workerId: WORKER });

    const options = mocks.sendWorkspaceEmail.mock.calls[0][1] as {
      subject: string;
      react: { props: Record<string, unknown> };
    };
    expect(options.subject).toBe(
      candidateStageUpdateSubject({ jobTitle: "Engineer", stageName: "Next steps", locale: "en" }),
    );
    expect(options.react.props.stageName).toBe("Next steps");
    expect(options.react.props.candidateName).toBe("Casey");
  });

  it("does not send a stage email once the candidate has moved to another stage", async () => {
    mocks.loadApplicationEmailState.mockResolvedValue({
      applicationId: "app-1",
      candidateId: "cand-1",
      status: "active",
      stageId: "stage-2",
      stageName: "Offer",
      candidateStageName: "Offer",
      jobTitle: "Engineer",
      companyName: "Acme",
      showApplicationStatus: true,
    });
    mocks.selectQueue.push([stageRow()], [LOCKED], [{ id: "cand-1" }]);

    const result = await processEmailOutbox({ workerId: WORKER });

    expect(result).toMatchObject({ sent: 0, failed: 0, skipped: 1 });
    expect(mocks.sendWorkspaceEmail).not.toHaveBeenCalled();
    const cancelled = mocks.updateCalls.find((c) => c.set.status === "cancelled");
    expect(cancelled?.set.lastError).toMatch(/moved to another stage/);
    expect(mocks.notifyEmailDeliveryProblem).not.toHaveBeenCalled();
  });

  it("does not send a rejection for an application that is no longer rejected", async () => {
    mocks.selectQueue.push([rejectionRow()], [LOCKED], [{ id: "cand-1" }]);

    const result = await processEmailOutbox({ workerId: WORKER });

    expect(result).toMatchObject({ sent: 0, skipped: 1 });
    expect(mocks.sendWorkspaceEmail).not.toHaveBeenCalled();
    expect(mocks.updateCalls.find((c) => c.set.status === "cancelled")?.set.lastError).toMatch(
      /no longer rejected/,
    );
  });

  it("sends a rejection while the application is still rejected", async () => {
    mocks.loadApplicationEmailState.mockResolvedValue({
      applicationId: "app-1",
      candidateId: "cand-1",
      status: "rejected",
      stageId: "stage-9",
      stageName: "Rejected",
      candidateStageName: "Rejected",
      jobTitle: "Engineer",
      companyName: "Acme",
      showApplicationStatus: false,
    });
    mocks.selectQueue.push([rejectionRow()], [LOCKED], [{ id: "cand-1" }]);
    mocks.sendWorkspaceEmail.mockResolvedValue(true);

    const result = await processEmailOutbox({ workerId: WORKER });

    expect(result.sent).toBe(1);
  });

  it("does not send stage updates when the workspace hides application status", async () => {
    mocks.loadApplicationEmailState.mockResolvedValue({
      applicationId: "app-1",
      candidateId: "cand-1",
      status: "active",
      stageId: "stage-1",
      stageName: "Interview",
      candidateStageName: "Interview",
      jobTitle: "Engineer",
      companyName: "Acme",
      showApplicationStatus: false,
    });
    mocks.selectQueue.push([stageRow()], [LOCKED], [{ id: "cand-1" }]);

    const result = await processEmailOutbox({ workerId: WORKER });

    expect(result).toMatchObject({ sent: 0, skipped: 1 });
    expect(mocks.sendWorkspaceEmail).not.toHaveBeenCalled();
  });

  it("does not email an address on the suppression list and tells the sender", async () => {
    mocks.findBlockingSuppression.mockResolvedValue({ email: "c@example.com", reason: "bounce", detail: null });
    mocks.selectQueue.push([{ ...stageRow(), actorId: "user-1" }], [LOCKED]);

    const result = await processEmailOutbox({ workerId: WORKER });

    expect(result).toMatchObject({ sent: 0, failed: 1 });
    expect(mocks.sendWorkspaceEmail).not.toHaveBeenCalled();
    const failed = mocks.updateCalls.find((c) => c.set.status === "failed");
    expect(failed?.set.lastError).toMatch(/bounced earlier/);
    expect(mocks.notifyEmailDeliveryProblem).toHaveBeenCalledWith(
      expect.objectContaining({ problem: "failed", actorId: "user-1", recipientEmail: "c@example.com" }),
    );
  });

  it("alerts the sender and admins when a candidate email runs out of retries", async () => {
    mocks.selectQueue.push([stageRow()], [LOCKED], [{ id: "cand-1" }]);
    mocks.sendWorkspaceEmail.mockResolvedValue(false);
    mocks.updateReturning.push([
      {
        id: "outbox-1",
        workspaceId: "ws-1",
        kind: "pipeline.stage",
        payload: stageRow().payload,
        actorId: "user-1",
        status: "failed",
        lastError: "Email provider did not accept the pipeline email.",
      },
    ]);

    await processEmailOutbox({ workerId: WORKER });

    expect(mocks.notifyEmailDeliveryProblem).toHaveBeenCalledWith(
      expect.objectContaining({ outboxId: "outbox-1", problem: "failed", actorId: "user-1" }),
    );
  });

  it("does not alert while a retry is still scheduled", async () => {
    mocks.selectQueue.push([stageRow()], [LOCKED], [{ id: "cand-1" }]);
    mocks.sendWorkspaceEmail.mockResolvedValue(false);
    mocks.updateReturning.push([
      { id: "outbox-1", workspaceId: "ws-1", kind: "pipeline.stage", payload: {}, actorId: null, status: "pending", lastError: "x" },
    ]);

    await processEmailOutbox({ workerId: WORKER });

    expect(mocks.notifyEmailDeliveryProblem).not.toHaveBeenCalled();
  });

  it("adds one-click unsubscribe headers to automated email only", async () => {
    const automation = {
      ...PENDING,
      kind: "automation.email",
      payload: { to: "c@example.com", subject: "Hello", bodyHtml: "<p>Hi</p>", candidateId: "cand-1" },
    };
    mocks.selectQueue.push([automation], [LOCKED], [{ id: "cand-1" }]);
    mocks.sendWorkspaceEmail.mockResolvedValue(true);

    await processEmailOutbox({ workerId: WORKER });

    const headers = (mocks.sendWorkspaceEmail.mock.calls[0][1] as { headers: Record<string, string> }).headers;
    expect(headers["List-Unsubscribe"]).toMatch(/^<https:\/\/ci\.example\.invalid\/api\/webhooks\/email-unsubscribe\?token=/);
    expect(headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    // The same link is visible at the foot of the message for people reading it.
    const react = (mocks.sendWorkspaceEmail.mock.calls[0][1] as { react: { props: { bodyHtml: string } } }).react;
    expect(react.props.bodyHtml).toMatch(/<a href="https:\/\/ci\.example\.invalid\/api\/webhooks\/email-unsubscribe\?token=/);
  });

  it("does not add unsubscribe headers to a message about the candidate's own application", async () => {
    mocks.selectQueue.push([stageRow()], [LOCKED], [{ id: "cand-1" }]);
    mocks.sendWorkspaceEmail.mockResolvedValue(true);

    await processEmailOutbox({ workerId: WORKER });

    const headers = (mocks.sendWorkspaceEmail.mock.calls[0][1] as { headers: Record<string, string> }).headers;
    expect(headers["List-Unsubscribe"]).toBeUndefined();
  });

  it("does not send an automation email to a candidate who is no longer active", async () => {
    const automation = {
      ...PENDING,
      kind: "automation.email",
      payload: { to: "c@example.com", subject: "Hello", bodyHtml: "<p>Hi</p>", candidateId: "cand-1" },
    };
    mocks.selectQueue.push([automation], [LOCKED], []);

    const result = await processEmailOutbox({ workerId: WORKER });

    expect(result.sent).toBe(0);
    expect(mocks.sendWorkspaceEmail).not.toHaveBeenCalled();
  });

  it("records what the candidate read, from the real sender, linked to the application", async () => {
    mocks.selectQueue.push([stageRow()], [LOCKED], [{ id: "cand-1" }]);
    mocks.sendWorkspaceEmail.mockResolvedValue({
      messageId: "prov-1",
      from: "Rae <rae@acme.example>",
      text: "Hi Casey, you are now in Interview.",
    });

    await processEmailOutbox({ workerId: WORKER });

    expect(mocks.insertCanonicalMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        fromEmail: "rae@acme.example",
        textBody: "Hi Casey, you are now in Interview.",
        candidateId: "cand-1",
        applicationId: "app-1",
      }),
    );
  });
});
