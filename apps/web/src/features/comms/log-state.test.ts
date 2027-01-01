import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { OUTBOX_KINDS } from "@/lib/email/kinds";
import { CANDIDATE_EMAIL_KINDS } from "@/lib/email/outbox-subject";
import { SAMPLE_RECIPIENT_NOTE } from "@/lib/email/outbox-processor";
import { suppressionNote } from "@/lib/email/suppression";
import en from "../../../messages/en.json";

import { outboxState } from "./log";
import { communicationKindKey } from "./log-shared";

/** Mail to members and signers, plus what names no candidate yet. Never in the log. */
const NOT_LOGGED = [
  "application.received.recruiter",
  "application.draft.candidate",
  "interview.interviewer",
  "interview.times.needed",
  // A subscriber to job alerts is not a candidate.
  "job.alert.confirm",
  "job.alert.digest",
  "native.signature.otp",
  "report.scheduled",
  "team.digest",
];

const row = (over: Partial<Parameters<typeof outboxState>[0]>) => ({
  status: "pending",
  lastError: null,
  sendAt: null,
  accepted: false,
  skipped: null,
  deliveryStatus: null,
  ...over,
});

describe("communications log states", () => {
  const now = new Date("2027-01-10T12:00:00Z");

  it("classifies every email kind, so a new one cannot go missing unnoticed", () => {
    expect([...CANDIDATE_EMAIL_KINDS, ...NOT_LOGGED].sort()).toEqual([...OUTBOX_KINDS.keys()].sort());
    const labels = en.features.commsLog.kind as Record<string, string>;
    for (const kind of CANDIDATE_EMAIL_KINDS) expect(labels[communicationKindKey(kind)], kind).toBeTruthy();
  });

  it.each([
    [row({}), "queued", null],
    [row({ sendAt: "2027-01-11T00:00:00Z" }), "scheduled", null],
    [row({ status: "sent" }), "sent", null],
    [row({ status: "failed", accepted: true }), "sent", null],
    [row({ status: "sent", deliveryStatus: "bounced" }), "bounced", null],
    [row({ status: "failed", lastError: suppressionNote("complaint") }), "not_sent", "suppressed"],
    [row({ status: "failed", lastError: "The candidate does not have an email address." }), "not_sent", "no_address"],
    [row({ status: "failed", lastError: "Delivery outcome unknown: x" }), "failed", "unknown_outcome"],
    [row({ status: "failed", lastError: "550 mailbox full" }), "failed", "delivery_failed"],
    [row({ status: "cancelled", lastError: SAMPLE_RECIPIENT_NOTE }), "not_sent", "sample"],
    [row({ status: "cancelled", lastError: "Cancelled: the application changed again before this email was sent." }), "cancelled", "superseded"],
    [row({ status: "cancelled", skipped: "consent_ended" }), "not_sent", "consent_ended"],
  ])("%#: %s", (input, state, reason) => {
    expect(outboxState(input, false, now)).toEqual({ state, reason });
  });

  it("calls a waiting email held back only while a rejection holds it", () => {
    expect(outboxState(row({ sendAt: "2027-01-11T00:00:00Z" }), true, now).state).toBe("held");
    expect(outboxState(row({}), true, now).state).toBe("queued");
  });
});
