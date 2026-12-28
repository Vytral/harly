import { describe, expect, it, vi } from "vitest";

// F1-14: application confirmation + recruiter notification emails must go
// through the durable email_outbox (enqueue + immediate process attempt) instead
// of a fire-and-forget `void`. This asserts the wiring: one candidate row plus
// one row per owner, with the right kinds/payloads, and that delivery is
// delegated to the idempotent worker.

const mocks = vi.hoisted(() => {
  return {
    enqueueEmailOutbox: vi.fn(),
    processEmailOutbox: vi.fn(),
  };
});

vi.mock("@/lib/email/outbox-processor", () => ({
  enqueueEmailOutbox: mocks.enqueueEmailOutbox,
  processEmailOutbox: mocks.processEmailOutbox,
}));

// The workspace never chose anything about the confirmation, so it is sent.
vi.mock("@harly/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@harly/db")>()),
  db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }) },
}));

import { sendApplicationReceivedEmails } from "./notifications";

const EMAIL = {
  workspaceId: "ws-1",
  workspaceName: "Acme",
  workspaceSlug: "acme",
  applicationId: "application-1",
  candidateId: "candidate-1",
  candidateEmail: "candi@example.com",
  candidateFirstName: "Candi",
  candidateName: "Candi Date",
  jobTitle: "Engineer",
  ownerEmails: ["owner-a@example.com", "owner-b@example.com"],
};

describe("F1-14 application-received emails use the durable outbox", () => {
  it("enqueues one candidate + one recruiter row per owner and processes them", async () => {
    mocks.enqueueEmailOutbox
      .mockResolvedValueOnce("out-candidate")
      .mockResolvedValueOnce("out-owner-a")
      .mockResolvedValueOnce("out-owner-b");
    mocks.processEmailOutbox.mockResolvedValue({ processed: 3, sent: 3, failed: 0 });

    await sendApplicationReceivedEmails({
      ...EMAIL,
      ownerRecipients: [
        { email: "owner-a@example.com", preferredEmailLocale: "de" },
        { email: "owner-b@example.com", preferredEmailLocale: "fr" },
      ],
    } as never);

    expect(mocks.enqueueEmailOutbox).toHaveBeenCalledTimes(3);

    const kinds = mocks.enqueueEmailOutbox.mock.calls.map((c) => c[1]);
    expect(kinds).toEqual([
      "application.received.candidate",
      "application.received.recruiter",
      "application.received.recruiter",
    ]);

    const candidatePayload = mocks.enqueueEmailOutbox.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(candidatePayload).toMatchObject({
      candidateEmail: "candi@example.com",
      jobTitle: "Engineer",
      workspaceSlug: "acme",
      applicationId: "application-1",
    });

    const recruiterPayload = mocks.enqueueEmailOutbox.mock.calls[1]?.[2] as Record<string, unknown>;
    expect(recruiterPayload).toMatchObject({
      ownerEmail: "owner-a@example.com",
      candidateName: "Candi Date",
      candidateId: "candidate-1",
      applicationId: "application-1",
      recipientLocale: "de",
    });
    expect(mocks.enqueueEmailOutbox.mock.calls[2]?.[2]).toMatchObject({
      ownerEmail: "owner-b@example.com",
      recipientLocale: "fr",
    });

    expect(mocks.processEmailOutbox).toHaveBeenCalledTimes(1);
    expect(mocks.processEmailOutbox.mock.calls[0]?.[0]).toMatchObject({
      ids: ["out-candidate", "out-owner-a", "out-owner-b"],
      workspaceId: "ws-1",
    });
  });

  it("gives a second application by the same candidate its own recruiter email", async () => {
    mocks.enqueueEmailOutbox.mockReset();
    mocks.processEmailOutbox.mockReset();
    mocks.enqueueEmailOutbox.mockResolvedValue("out");
    mocks.processEmailOutbox.mockResolvedValue({ processed: 1, sent: 1, failed: 0 });

    // The durable key names the application, so the second email is not dropped.
    await sendApplicationReceivedEmails({ ...EMAIL, ownerEmails: ["owner-a@example.com"] } as never);
    await sendApplicationReceivedEmails({
      ...EMAIL,
      applicationId: "application-2",
      ownerEmails: ["owner-a@example.com"],
    } as never);

    const recruiterCalls = mocks.enqueueEmailOutbox.mock.calls.filter((c) => c[1] === "application.received.recruiter");
    expect(recruiterCalls).toHaveLength(2);
    expect(recruiterCalls[0]?.[3]).toBe("application-received:application-1:recruiter:owner-a@example.com");
    expect(recruiterCalls[1]?.[3]).toBe("application-received:application-2:recruiter:owner-a@example.com");
  });

  it("keys the candidate confirmation on the application so a retry of the same submit dedupes", async () => {
    mocks.enqueueEmailOutbox.mockReset();
    mocks.processEmailOutbox.mockReset();
    mocks.enqueueEmailOutbox.mockResolvedValue("out");
    mocks.processEmailOutbox.mockResolvedValue({ processed: 1, sent: 1, failed: 0 });

    await sendApplicationReceivedEmails({ ...EMAIL, ownerEmails: [] } as never);

    expect(mocks.enqueueEmailOutbox.mock.calls[0]?.[3]).toBe("application-received:application-1:candidate");
  });

  it("never throws when the outbox or mail delivery fails (application is already saved)", async () => {
    mocks.enqueueEmailOutbox.mockReset();
    mocks.processEmailOutbox.mockReset();
    mocks.enqueueEmailOutbox.mockResolvedValue("out");
    mocks.processEmailOutbox.mockRejectedValue(new Error("no email provider"));
    await expect(sendApplicationReceivedEmails(EMAIL as never)).resolves.toBeUndefined();

    mocks.enqueueEmailOutbox.mockRejectedValue(new Error("db down"));
    await expect(sendApplicationReceivedEmails(EMAIL as never)).resolves.toBeUndefined();
  });
});
