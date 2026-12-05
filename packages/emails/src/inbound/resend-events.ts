/**
 * Resend delivery events (`email.bounced`, `email.complained`, ...). They tell
 * Harly what happened to a message after the provider accepted it, which an
 * accepted send alone never reveals. Signed exactly like Resend's inbound
 * webhook, so `verifyResendSignature` verifies both.
 */

export type DeliveryEventKind = "bounced" | "complained";

export type ResendDeliveryEvent = {
  kind: DeliveryEventKind;
  /** The Resend email id, stored on the outbox row as `provider_message_id`. */
  providerMessageId: string;
  /** Addresses the event is about (the recipients of the original message). */
  recipients: string[];
  /**
   * True when retrying can never succeed (a permanent bounce, or a complaint).
   * A transient bounce, such as a full mailbox, is recorded but does not
   * suppress the address.
   */
  permanent: boolean;
  /** Short, provider-supplied reason. Never contains the message body. */
  detail: string | null;
  occurredAt: Date;
};

type RawEvent = {
  type?: unknown;
  created_at?: unknown;
  data?: {
    email_id?: unknown;
    to?: unknown;
    bounce?: { type?: unknown; subType?: unknown; message?: unknown };
  };
};

/** The event type of a Resend webhook body, or null when the body is not a Resend event. */
export function peekResendEventType(rawBody: string): string | null {
  try {
    const parsed = JSON.parse(rawBody) as RawEvent;
    return typeof parsed.type === "string" ? parsed.type : null;
  } catch {
    return null;
  }
}

/**
 * Parse a bounce or complaint. Returns null for every other event type
 * (sent, delivered, opened, inbound mail), which the caller acknowledges
 * and ignores.
 */
export function parseResendDeliveryEvent(rawBody: string): ResendDeliveryEvent | null {
  let parsed: RawEvent;
  try {
    parsed = JSON.parse(rawBody) as RawEvent;
  } catch {
    return null;
  }
  const kind: DeliveryEventKind | null =
    parsed.type === "email.bounced"
      ? "bounced"
      : parsed.type === "email.complained"
        ? "complained"
        : null;
  const emailId = parsed.data?.email_id;
  if (!kind || typeof emailId !== "string" || !emailId) return null;

  const to = parsed.data?.to;
  const recipients = Array.isArray(to)
    ? to.filter((value): value is string => typeof value === "string")
    : typeof to === "string"
      ? [to]
      : [];
  const bounce = parsed.data?.bounce;
  const bounceType = typeof bounce?.type === "string" ? bounce.type : null;
  const detailParts = [
    bounceType,
    typeof bounce?.subType === "string" ? bounce.subType : null,
    typeof bounce?.message === "string" ? bounce.message : null,
  ].filter((part): part is string => Boolean(part));
  const createdAt =
    typeof parsed.created_at === "string" ? new Date(parsed.created_at) : new Date();

  return {
    kind,
    providerMessageId: emailId,
    recipients,
    permanent: kind === "complained" || bounceType?.toLowerCase() !== "transient",
    detail: detailParts.length > 0 ? detailParts.join(": ").slice(0, 300) : null,
    occurredAt: Number.isNaN(createdAt.getTime()) ? new Date() : createdAt,
  };
}
