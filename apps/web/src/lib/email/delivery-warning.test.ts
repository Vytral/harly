import { describe, expect, it } from "vitest";

import { makeT } from "@/test-support/translator";

import {
  offerSendOutcomeMessage,
  sanitizeDeliveryError,
  unshownEmailWarning,
  emailDeliveryWarning,
} from "./delivery-warning";

const t = makeT("server.emailDelivery");

describe("emailDeliveryWarning", () => {
  it("promises an automatic retry only when the outbox still holds the row", () => {
    expect(emailDeliveryWarning(t, "candidate email", [{ status: "pending" }])).toBe(
      "The candidate email could not be sent right now and will be retried automatically.",
    );
    expect(emailDeliveryWarning(t, "candidate email", [{ status: "processing" }])).toContain(
      "will be retried automatically",
    );
  });

  it("does not call a row held back on purpose a retry", () => {
    const now = new Date("2030-01-01T00:00:00Z");
    const later = new Date("2030-01-01T04:00:00Z");
    expect(emailDeliveryWarning(t, "candidate email", [{ status: "pending", sendAt: later }], now)).toBeUndefined();
    expect(
      emailDeliveryWarning(t, "candidate email", [{ status: "pending", sendAt: new Date("2029-12-31T00:00:00Z") }], now),
    ).toContain("will be retried automatically");
  });

  it("does not promise a retry for a terminal failure", () => {
    const message = emailDeliveryWarning(t, "interview email", [{ status: "failed" }]);
    expect(message).toContain("will not be retried automatically");
    expect(message).toContain("Delivery log");
    expect(message).not.toContain("will be retried");
  });

  it("prefers the terminal wording when one of several emails failed for good", () => {
    const message = emailDeliveryWarning(t, "candidate email", [
      { status: "pending" },
      { status: "failed" },
    ]);
    expect(message).toContain("will not be retried automatically");
  });

  it("returns nothing when every email was sent or cancelled by an operator", () => {
    expect(emailDeliveryWarning(t, "candidate email", [{ status: "sent" }])).toBeUndefined();
    expect(emailDeliveryWarning(t, "candidate email", [{ status: "cancelled" }])).toBeUndefined();
    expect(emailDeliveryWarning(t, "candidate email", [])).toBeUndefined();
  });
});

describe("unshownEmailWarning", () => {
  it("returns the email warning when the action did not already report it", () => {
    expect(unshownEmailWarning({ emailWarning: "The invitation could not be sent right now." })).toBe(
      "The invitation could not be sent right now.",
    );
  });

  it("does not repeat copy that scheduling already folded into warning", () => {
    const emailWarning = "The invitation could not be sent right now.";
    expect(
      unshownEmailWarning({
        warning: `The interview was scheduled. ${emailWarning}`,
        emailWarning,
      }),
    ).toBeUndefined();
  });

  it("is silent when there is no email warning", () => {
    expect(unshownEmailWarning({ warning: "Calendar conflict." })).toBeUndefined();
  });
});

describe("sanitizeDeliveryError", () => {
  it("removes query parameters and addresses before an error is stored on the outbox row", () => {
    const stored = sanitizeDeliveryError(
      'Failed query: insert into "mail_messages" ("to") values ($1)\nparams: casey@example.test',
    );
    expect(stored).not.toContain("casey@example.test");
    expect(stored).not.toContain("params");
    expect(stored).toContain("Failed query");
  });

  it("bounds the stored length", () => {
    expect(sanitizeDeliveryError("x".repeat(2000)).length).toBeLessThanOrEqual(500);
  });
});

describe("offerSendOutcomeMessage", () => {
  it("says queued for retry only while the outbox still holds the row", () => {
    expect(offerSendOutcomeMessage("pending", t)).toBe(t("offerRetryQueued"));
    expect(offerSendOutcomeMessage("processing", t)).toBe(t("offerRetryQueued"));
  });

  it("does not promise a retry after a terminal failure, and points at the delivery log", () => {
    const message = offerSendOutcomeMessage("failed", t);
    expect(message).toContain("Delivery log");
    expect(message).not.toContain("retried");
  });

  it("says plainly when the offer was already sent", () => {
    expect(offerSendOutcomeMessage("sent", t)).toBe(t("offerAlreadySent"));
  });
});
