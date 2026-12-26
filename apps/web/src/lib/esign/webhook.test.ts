import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";

import {
  verifyDocusealSecret,
  webhookEventKey,
  webhookMetadata,
  webhookSubmissionId,
  webhookSubmissionStatus,
  isVerifiedDocusealTerminalEvent,
  verifyDocusealWebhookAuth,
  type DocusealWebhookEvent,
} from "./webhook";

describe("docuseal webhook helpers", () => {
  it("verifies the shared secret in constant time", () => {
    expect(verifyDocusealSecret("abc", "abc")).toBe(true);
    expect(verifyDocusealSecret("abc", "abcd")).toBe(false);
    expect(verifyDocusealSecret("abc", "xyz")).toBe(false);
    expect(verifyDocusealSecret(null, "abc")).toBe(false);
    expect(verifyDocusealSecret("abc", null)).toBe(false);
  });

  it("resolves the submission id for submission-level events", () => {
    const event: DocusealWebhookEvent = {
      event_type: "submission.completed",
      data: { id: 42, status: "completed" },
    };
    expect(webhookSubmissionId(event)).toBe("42");
    expect(webhookSubmissionStatus(event)).toBe("completed");
  });

  it("resolves the submission id from the nested block for form events", () => {
    const event: DocusealWebhookEvent = {
      event_type: "form.completed",
      data: {
        id: 7, // submitter id, NOT the submission id
        status: "completed",
        submission: { id: 99, status: "completed" },
      },
    };
    expect(webhookSubmissionId(event)).toBe("99");
    expect(webhookSubmissionStatus(event)).toBe("completed");
  });

  it("reads correlation metadata and builds a stable event key", () => {
    const event: DocusealWebhookEvent = {
      event_type: "submission.completed",
      timestamp: "2026-07-22T10:00:00Z",
      data: { id: 5, metadata: { offerId: "off_1", workspaceId: "ws_1" } },
    };
    expect(webhookMetadata(event, "offerId")).toBe("off_1");
    expect(webhookMetadata(event, "missing")).toBeNull();
    expect(webhookEventKey(event)).toBe("5|submission.completed|2026-07-22T10:00:00Z");
  });
});

describe("docuseal webhook authentication", () => {
  it("accepts a body HMAC carried in a header", () => {
    const body = JSON.stringify({ event_type: "submission.completed" });
    const signature = createHmac("sha256", "secret").update(body).digest("hex");

    expect(
      verifyDocusealWebhookAuth({
        rawBody: body,
        signature: `sha256=${signature}`,
        sharedSecret: null,
        expectedSecret: "secret",
      }),
    ).toBe(true);
  });

  it("falls back to a shared secret header, never a URL value", () => {
    expect(
      verifyDocusealWebhookAuth({
        rawBody: "{}",
        signature: null,
        sharedSecret: "secret",
        expectedSecret: "secret",
      }),
    ).toBe(true);
    expect(
      verifyDocusealWebhookAuth({
        rawBody: "{}",
        signature: null,
        sharedSecret: "wrong",
        expectedSecret: "secret",
      }),
    ).toBe(false);
  });
});

describe("webhook as DocuSeal sends it", () => {
  // DocuSeal 3.3.4 signs "<unix time>.<raw body>" with its own `whsec_` secret,
  // which Harly never receives, and sends the configured secret header too.
  const body = JSON.stringify({ event_type: "submission.completed" });
  const sign = (timestamp: number, key = "whsec_held_by_docuseal_only") =>
    `${timestamp}.${createHmac("sha256", key).update(`${timestamp}.${body}`).digest("hex")}`;
  const now = Math.floor(Date.now() / 1000);
  const check = (signature: string | null, sharedSecret: string | null) =>
    verifyDocusealWebhookAuth({ rawBody: body, signature, sharedSecret, expectedSecret: "secret" });

  it("is accepted on the secret header", () => {
    expect(check(sign(now), "secret")).toBe(true);
  });

  it("is refused without the secret header or with the wrong one", () => {
    expect(check(sign(now), null)).toBe(false);
    expect(check(sign(now), "wrong")).toBe(false);
    expect(check(sign(now, "secret"), null)).toBe(false);
  });

  // The signature cannot be checked, so it neither proves nor disproves anything.
  it("does not judge a timestamp it cannot authenticate", () => {
    expect(check(sign(now - 86_400), "secret")).toBe(true);
  });

  it("refuses a signature in neither known shape, secret header or not", () => {
    for (const signature of [
      "nonsense",
      "abc.def",
      `${now}.`,
      `${now}.${"a".repeat(63)}`,
      `${now}.${"a".repeat(64)}.extra`,
      `t=${now},v1=${"a".repeat(64)}`,
    ]) {
      expect(check(signature, "secret"), signature).toBe(false);
    }
  });

  it("still refuses a wrong body HMAC even with the right secret header", () => {
    expect(check("0".repeat(64), "secret")).toBe(false);
    expect(check(`sha256=${"0".repeat(64)}`, "secret")).toBe(false);
  });
});

describe("verified DocuSeal terminal events", () => {
  it("only accepts completion after an active provider status check", () => {
    expect(isVerifiedDocusealTerminalEvent("submission.completed", "completed")).toBe(true);
    expect(isVerifiedDocusealTerminalEvent("submission.completed", "pending")).toBe(false);
    expect(isVerifiedDocusealTerminalEvent("form.completed", "completed")).toBe(true);
    expect(isVerifiedDocusealTerminalEvent("submission.declined", "declined")).toBe(true);
  });
});
