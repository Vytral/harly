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
    loadTeamMemberEmailLocale: vi.fn(),
    findBlockingSuppression: vi.fn(),
    notifyEmailDeliveryProblem: vi.fn(),
    resolveCandidateReplyTo: vi.fn(),
  };
});

// Which names may be shown is read from the database; see team-mask.integration.test.ts.
vi.mock("@/features/comms/team-mask", () => ({ teamEmailMask: async () => null }));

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
    interviews: {},
  };
});

vi.mock("@/lib/email", () => ({ sendWorkspaceEmail: mocks.sendWorkspaceEmail }));
// Delivery asks for the stage email rule; these cases have none.
vi.mock("@/features/comms/settings", () => ({
  readCommsSettings: async () => ({ stageEmailPolicy: null, stageModes: new Map() }),
}));
vi.mock("@/features/offers/events", () => ({
  persistOfferEvent: vi.fn(),
  publishOfferEvents: vi.fn(),
}));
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
  loadTeamMemberEmailLocale: mocks.loadTeamMemberEmailLocale,
}));
// Who may still receive a team email is covered against the database in comms.
vi.mock("@/features/comms/team-email-access", () => ({
  TEAM_EMAIL_KINDS: new Set<string>(),
  mayStillEmailMember: vi.fn(async () => true),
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
  interviewTeamNoticeSubject,
  offerExtendedSubject,
  offerWithdrawnSubject,
  renderEmailText,
} from "@harly/emails";

import { interviewTypeTitle } from "@/features/interviews/shared";
import { translatorFor } from "@/i18n/translator";

import { staleInterviewEmailReason } from "./kinds/shared-interview";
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
  mocks.renderActiveEmailTemplate.mockReset().mockResolvedValue(null);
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
  mocks.loadTeamMemberEmailLocale.mockReset().mockResolvedValue(null);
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
      candidateStageUpdateSubject({ jobTitle: "Engineer", stageName: "Gespräch", locale: "de" }),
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

  it("never renders internal notes in the candidate's interview email, even from an older queued row", async () => {
    const row = {
      ...PENDING,
      kind: "interview.scheduled",
      payload: {
        candidateEmail: "c@example.com",
        candidateName: "Casey Doe",
        companyName: "Acme",
        jobTitle: "Engineer",
        scheduledAt: "2099-03-10T10:00:00.000Z",
        // Rows queued before notes and the candidate message were split carried the internal notes here.
        notes: "INTERNAL: a flight risk",
        candidateMessage: "Bring a laptop",
      },
    };
    mocks.selectQueue.push([row], [LOCKED], [{ id: "cand-1" }]);
    mocks.sendWorkspaceEmail.mockResolvedValue(true);
    await processEmailOutbox({ workerId: WORKER });
    const sentOptions = mocks.sendWorkspaceEmail.mock.calls[0][1] as {
      react: { props: Record<string, unknown> };
      attachments: Array<{ content: Buffer }>;
    };

    expect(sentOptions.react.props.candidateMessage).toBe("Bring a laptop");
    expect(JSON.stringify(sentOptions.react.props)).not.toContain("flight risk");
    expect(sentOptions.attachments[0]!.content.toString("utf8")).not.toContain("flight risk");
    expect(sentOptions.attachments[0]!.content.toString("utf8")).toContain("Bring a laptop");
  });

  it("splits the interview date and time into separate template variables and offers the meeting link", async () => {
    const row = {
      ...PENDING,
      kind: "interview.scheduled",
      payload: {
        candidateEmail: "c@example.com",
        candidateName: "Casey Doe",
        companyName: "Acme",
        jobTitle: "Engineer",
        scheduledAt: "2099-03-10T15:30:00.000Z",
        timeZone: "UTC",
        location: "https://meet.example.com/abc",
      },
    };
    mocks.selectQueue.push([row], [LOCKED], [{ id: "cand-1" }]);
    mocks.sendWorkspaceEmail.mockResolvedValue(true);
    await processEmailOutbox({ workerId: WORKER });
    const variables = mocks.renderActiveEmailTemplate.mock.calls.at(-1)![2] as Record<string, string>;

    expect(variables.interview_date).toContain("2099");
    expect(variables.interview_date).not.toMatch(/\d:\d\d/);
    expect(variables.interview_time).toMatch(/3:30/);
    expect(variables.interview_time).not.toContain("2099");
    expect(variables.meeting_link).toBe("https://meet.example.com/abc");
  });

  it("emails an interviewer with a calendar file and shows them the internal notes", async () => {
    const row = {
      ...PENDING,
      kind: "interview.interviewer",
      payload: {
        recipientEmail: "sam@example.com",
        recipientName: "Sam",
        action: "scheduled",
        candidateName: "Casey Doe",
        companyName: "Acme",
        jobTitle: "Engineer",
        scheduledAt: "2099-03-10T15:30:00.000Z",
        timeZone: "UTC",
        durationMins: 45,
        interviewId: "iv-1",
        notes: "Ask about Go",
      },
    };
    // claimed row, locked re-read, the interview's current state.
    mocks.selectQueue.push([row], [LOCKED], [{ status: "scheduled", scheduledAt: new Date("2099-03-10T15:30:00.000Z"), updatedAt: new Date() }]);
    mocks.sendWorkspaceEmail.mockResolvedValue(true);
    const result = await processEmailOutbox({ workerId: WORKER });
    const options = mocks.sendWorkspaceEmail.mock.calls[0]![1] as {
      to: string;
      subject: string;
      react: { props: Record<string, unknown> };
      attachments: Array<{ content: Buffer }>;
    };

    expect(result.sent).toBe(1);
    expect(options.to).toBe("sam@example.com");
    expect(options.react.props.notes).toBe("Ask about Go");
    expect(options.attachments[0]!.content.toString("utf8")).toContain("METHOD:REQUEST");
  });

  it("drops a queued interviewer invitation for an interview that was canceled meanwhile", async () => {
    const row = {
      ...PENDING,
      kind: "interview.interviewer",
      payload: {
        recipientEmail: "sam@example.com",
        action: "scheduled",
        candidateName: "Casey Doe",
        companyName: "Acme",
        jobTitle: "Engineer",
        scheduledAt: "2099-03-10T15:30:00.000Z",
        interviewId: "iv-1",
      },
    };
    mocks.selectQueue.push([row], [LOCKED], [{ status: "canceled", scheduledAt: new Date("2099-03-10T15:30:00.000Z"), updatedAt: new Date() }]);
    const result = await processEmailOutbox({ workerId: WORKER });

    expect(mocks.sendWorkspaceEmail).not.toHaveBeenCalled();
    expect(result.sent).toBe(0);
    expect(mocks.updateCalls.some((call) => call.set.status === "cancelled")).toBe(true);
  });

  it("does not send an offer reminder to an address on the suppression list", async () => {
    mocks.findBlockingSuppression.mockResolvedValue({ email: "c@example.com", reason: "complaint", detail: null });
    const row = {
      ...PENDING,
      kind: "offer.reminder",
      actorId: "user-1",
      payload: { offerId: "offer-1", variant: "reminder" },
    };
    mocks.selectQueue.push([row], [LOCKED], [OFFER_SENT], [RECIPIENT]);

    const result = await processEmailOutbox({ workerId: WORKER });

    expect(result).toMatchObject({ sent: 0, failed: 1 });
    expect(mocks.sendWorkspaceEmail).not.toHaveBeenCalled();
    expect(mocks.findBlockingSuppression).toHaveBeenCalledWith("ws-1", ["c@example.com"], "transactional");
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

describe("recipient language and links", () => {
  beforeEach(reset);

  type Sent = {
    subject: string;
    react: Parameters<typeof renderEmailText>[0] & { props: Record<string, unknown> };
    attachments?: Array<{ contentType: string }>;
  };
  const sent = () => mocks.sendWorkspaceEmail.mock.calls[0]![1] as Sent;

  const invite = (payload: Record<string, unknown> = {}) => ({
    ...PENDING,
    kind: "interview.scheduled",
    payload: {
      candidateEmail: "c@example.com",
      candidateName: "Casey Doe",
      companyName: "Acme",
      jobTitle: "Engineer",
      interviewTypeId: "technical",
      modeId: "video",
      scheduledAt: "2099-01-12T12:30:00.000Z",
      timeZone: "America/Santiago",
      durationMins: 45,
      recipientLocale: "es",
      ...payload,
    },
  });

  it("asks for a custom interview invitation in the candidate's language", async () => {
    mocks.selectQueue.push([invite()], [LOCKED], [{ id: "cand-1" }]);
    mocks.renderActiveEmailTemplate.mockResolvedValue({ subject: "Entrevista", bodyHtml: "<p>Hola</p>" });
    mocks.sendWorkspaceEmail.mockResolvedValue(true);

    await processEmailOutbox({ workerId: WORKER });

    expect(mocks.renderActiveEmailTemplate).toHaveBeenCalledWith(
      "ws-1",
      "interview_invite",
      expect.anything(),
      "es",
    );
    expect(sent().react.props.locale).toBe("es");
  });

  it("adds time, zone, meeting link and the recruiter's message to a custom invitation that omits them", async () => {
    mocks.selectQueue.push(
      [invite({ location: "https://meet.example.com/abc", candidateMessage: "Trae <b>tu</b> portafolio", notes: "INTERNAL" })],
      [LOCKED],
      [{ id: "cand-1" }],
    );
    mocks.renderActiveEmailTemplate.mockResolvedValue({ subject: "Entrevista", bodyHtml: "<p>Hola Casey</p>" });
    mocks.sendWorkspaceEmail.mockResolvedValue(true);

    await processEmailOutbox({ workerId: WORKER });

    const text = await renderEmailText(sent().react);
    expect(text).toContain("Hola Casey");
    expect(text).toMatch(/12 ene 2099, 0?9:30 \(America\/Santiago\)/);
    expect(text).toContain("https://meet.example.com/abc");
    expect(text).toContain("Trae <b>tu</b> portafolio");
    expect(text).not.toContain("INTERNAL");
    expect(sent().attachments?.[0]?.contentType).toContain("text/calendar");
  });

  it("asks for a custom offer email in the candidate's language", async () => {
    const row = { ...PENDING, payload: { ...PENDING.payload, recipientLocale: "fr" } };
    mocks.selectQueue.push([row], [LOCKED], [OFFER_DRAFT], [APPLICATION_ACTIVE], [RECIPIENT]);
    mocks.renderActiveEmailTemplate.mockResolvedValue({ subject: "Offre", bodyHtml: "<p>Bonjour</p>" });
    mocks.sendWorkspaceEmail.mockResolvedValue(true);

    await processEmailOutbox({ workerId: WORKER });

    expect(mocks.renderActiveEmailTemplate).toHaveBeenCalledWith("ws-1", "offer", expect.anything(), "fr");
    expect(sent().react.props.locale).toBe("fr");
  });

  const teamNotice = (payload: Record<string, unknown> = {}) => ({
    ...PENDING,
    kind: "interview.interviewer",
    payload: {
      recipientEmail: "sam@example.com",
      recipientName: "Sam",
      action: "scheduled",
      candidateName: "Casey Doe",
      companyName: "Acme",
      jobTitle: "Engineer",
      interviewTypeId: "technical",
      modeId: "video",
      scheduledAt: "2099-01-12T12:30:00.000Z",
      timeZone: "America/Santiago",
      interviewId: "int-1",
      ...payload,
    },
  });

  it.each(["scheduled", "rescheduled", "canceled", "reminder", "feedback_due"] as const)(
    "writes the %s notice in the teammate's saved language, also for rows queued as English",
    async (action) => {
      mocks.loadTeamMemberEmailLocale.mockResolvedValue("de");
      mocks.selectQueue.push([teamNotice({ action, recipientLocale: "en" })], [LOCKED], []);
      mocks.sendWorkspaceEmail.mockResolvedValue(true);

      const result = await processEmailOutbox({ workerId: WORKER });

      expect(result.sent).toBe(1);
      expect(mocks.loadTeamMemberEmailLocale).toHaveBeenCalledWith("sam@example.com", expect.anything());
      expect(sent().subject).toBe(
        interviewTeamNoticeSubject({ action, candidateName: "Casey Doe", jobTitle: "Engineer", locale: "de" }),
      );
      expect(sent().react.props.locale).toBe("de");
      expect(sent().react.props.when).toMatch(/Jan/);
      expect(sent().react.props.interviewType).toBe(interviewTypeTitle(translatorFor("de", "labels.interviews"), "technical"));
    },
  );

  it("falls back to English for a teammate without a saved language", async () => {
    mocks.selectQueue.push([teamNotice()], [LOCKED], []);
    mocks.sendWorkspaceEmail.mockResolvedValue(true);
    await processEmailOutbox({ workerId: WORKER });
    expect(sent().react.props.locale).toBe("en");
  });

  const recruiterRow = (payload: Record<string, unknown>) => ({
    ...PENDING,
    kind: "application.received.recruiter",
    payload: {
      ownerEmail: "owner@example.com",
      candidateName: "Casey Doe",
      candidateEmail: "c@example.com",
      jobTitle: "Engineer",
      ...payload,
    },
  });

  it("links the new-application email to that candidate with the application open", async () => {
    mocks.selectQueue.push([recruiterRow({ candidateId: "cand-1", applicationId: "app-1" })], [LOCKED], [{ id: "cand-1" }]);
    mocks.sendWorkspaceEmail.mockResolvedValue(true);
    await processEmailOutbox({ workerId: WORKER });
    expect(sent().react.props.dashboardUrl).toMatch(/\/dashboard\/candidates\/cand-1\?application=app-1$/);
  });

  it.each([{}, { applicationId: "app-1" }, { candidateId: "cand-1" }])(
    "still sends a new-application email queued without both ids (%o)",
    async (ids) => {
      mocks.selectQueue.push([recruiterRow(ids)], [LOCKED], [{ id: "cand-1" }]);
      mocks.sendWorkspaceEmail.mockResolvedValue(true);
      const result = await processEmailOutbox({ workerId: WORKER });
      expect(result.sent).toBe(1);
      expect(sent().react.props.dashboardUrl).toMatch(/\/dashboard\/candidates$/);
    },
  );

  const stageRow = {
    ...PENDING,
    kind: "pipeline.stage",
    payload: {
      candidateEmail: "c@example.com",
      candidateName: "Casey Doe",
      applicationId: "app-1",
      jobTitle: "Engineer",
      stageId: "stage-1",
      stageName: "Interview",
      workspaceName: "Acme",
      type: "stage",
      recipientLocale: "es",
    },
  };
  const inStage = (candidateStageName: string) =>
    mocks.loadApplicationEmailState.mockResolvedValue({
      applicationId: "app-1",
      candidateId: "cand-1",
      status: "active",
      stageId: "stage-1",
      stageName: "Interview",
      candidateStageName,
      jobTitle: "Engineer",
      companyName: "Acme",
      showApplicationStatus: true,
    });

  it.each([
    ["Interview", "Entrevista"],
    ["Interview with the founders", "Interview with the founders"],
  ])("names stage %s as %s to a Spanish-speaking candidate", async (stored, shown) => {
    inStage(stored);
    mocks.selectQueue.push([stageRow], [LOCKED], [{ id: "cand-1" }]);
    mocks.sendWorkspaceEmail.mockResolvedValue(true);
    await processEmailOutbox({ workerId: WORKER });
    expect(sent().react.props.stageName).toBe(shown);
    expect(sent().subject).toBe(candidateStageUpdateSubject({ jobTitle: "Engineer", stageName: shown, locale: "es" }));
    expect(mocks.renderActiveEmailTemplate.mock.calls[0]![2]).toMatchObject({ stage_name: shown });
  });
});

describe("staleInterviewEmailReason", () => {
  const queued = { scheduledAt: "2099-03-10T10:00:00.000Z", revision: 1_000 };
  const current = (over: Partial<{ status: string; scheduledAt: Date; updatedAt: Date }> = {}) => ({
    status: "scheduled",
    scheduledAt: new Date("2099-03-10T10:00:00.000Z"),
    updatedAt: new Date(1_000),
    ...over,
  });

  it("sends when nothing changed", () => {
    expect(staleInterviewEmailReason("interview.scheduled", queued, current())).toBeNull();
  });

  it("drops an invite or a reschedule for an interview that is no longer scheduled", () => {
    for (const kind of ["interview.scheduled", "interview.rescheduled", "interview.reminder"]) {
      expect(staleInterviewEmailReason(kind, queued, current({ status: "canceled" }))).toMatch(/no longer scheduled/);
    }
  });

  it("still sends the cancellation of a canceled interview", () => {
    expect(staleInterviewEmailReason("interview.canceled", queued, current({ status: "canceled" }))).toBeNull();
  });

  it("drops an email that a later move superseded", () => {
    expect(
      staleInterviewEmailReason(
        "interview.rescheduled",
        queued,
        current({ scheduledAt: new Date("2099-03-12T10:00:00.000Z"), updatedAt: new Date(5_000) }),
      ),
    ).toMatch(/moved/);
  });

  it("is not fooled by a later provider write that left the time alone", () => {
    expect(
      staleInterviewEmailReason("interview.scheduled", queued, current({ updatedAt: new Date(5_000) })),
    ).toBeNull();
  });

  it("drops a reminder once the application was closed", () => {
    for (const applicationStatus of ["rejected", "withdrawn", "hired"]) {
      expect(
        staleInterviewEmailReason("interview.reminder", queued, { ...current(), applicationStatus }),
      ).toMatch(/no longer active/);
    }
    expect(
      staleInterviewEmailReason("interview.reminder", queued, { ...current(), applicationStatus: "active" }),
    ).toBeNull();
  });

  it("sends when the interview cannot be read", () => {
    expect(staleInterviewEmailReason("interview.scheduled", queued, null)).toBeNull();
  });
});
