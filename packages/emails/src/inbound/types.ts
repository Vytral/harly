export type CanonicalInboundAttachment = {
  filename: string;
  contentType: string;
  content: Buffer;
};

/**
 * Provider-agnostic shape every inbound email is normalized to before
 * reaching the processor. Adapters are the only code that knows about a
 * given provider's payload format.
 */
export type CanonicalInboundEmail = {
  messageId: string;
  inReplyTo?: string;
  references?: string[];
  from: string;
  to: string[];
  subject: string;
  textBody: string;
  htmlBody?: string;
  attachments: CanonicalInboundAttachment[];
  receivedAt: Date;
  /**
   * True only when the receiving provider reported a passing sender
   * authentication verdict (DMARC, or SPF and DKIM). Absent or false means the
   * From header is unproven and must not be used to attach the message to a
   * person's record.
   */
  senderAuthenticated?: boolean;
  /** An automatic reply or a bounce, see `isAutomaticMail`. */
  automatic?: boolean;
};

/**
 * Whether mail was sent by a machine rather than written by its sender: an
 * auto reply or a delivery report. Only what the headers declare is detected;
 * an out-of-office answer that declares nothing reads as a person.
 */
export function isAutomaticMail(input: {
  from: string;
  header: (name: string) => string | null | undefined;
}): boolean {
  const value = (name: string) => (input.header(name) ?? "").trim().toLowerCase();
  const submitted = value("auto-submitted");
  return (
    (submitted !== "" && !submitted.startsWith("no")) ||
    /(^|<)(mailer-daemon|postmaster)@/i.test(input.from.trim()) ||
    value("return-path") === "<>" ||
    value("content-type").startsWith("multipart/report") ||
    /^(auto_reply|bulk|junk)\b/.test(value("precedence")) ||
    value("x-autoreply") !== "" ||
    value("x-autorespond") !== ""
  );
}

/**
 * Reads the authentication headers a receiving provider stamps on a message.
 * A DMARC pass counts; so does an SPF pass together with a DKIM pass. A
 * missing or failing verdict is "not authenticated".
 */
export function senderAuthenticationPassed(headers: {
  authenticationResults?: string | null;
  receivedSpf?: string | null;
}): boolean {
  const results = (headers.authenticationResults ?? "").toLowerCase();
  const verdict = (name: string) =>
    new RegExp(`(?:^|[\\s;])${name}=pass(?:[\\s;(]|$)`).test(results);
  if (verdict("dmarc")) return true;
  const spf = verdict("spf") || /^\s*pass\b/i.test(headers.receivedSpf ?? "");
  return spf && verdict("dkim");
}

/**
 * The webhook payload itself is unusable (malformed JSON, an event type we do
 * not handle). Retrying cannot help, unlike a failed follow-up API call.
 */
export class InboundPayloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InboundPayloadError";
  }
}

export type InboundParseContext = {
  apiKey?: string;
  /** Receives a note whenever an adapter has to leave something out of the email. */
  warn?: (message: string, meta?: Record<string, unknown>) => void;
  /** How to download attachments, where the deployment can check the address first. */
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
};

export type InboundProviderId = "resend" | "postmark";

/**
 * A provider-specific inbound email adapter. `parse` is async because some
 * providers (Resend) only send metadata in the webhook payload and require
 * a follow-up API call to fetch the body/attachments; others (Postmark)
 * resolve synchronously from the payload alone.
 */
export interface InboundEmailAdapter {
  provider: InboundProviderId;
  verifySignature(rawBody: string, headers: Headers, secret: string): boolean;
  parse(
    rawBody: string,
    ctx: InboundParseContext,
  ): Promise<CanonicalInboundEmail>;
}
