import type React from "react";

export type SendEmailOptions = {
  to: string;
  subject: string;
  react: React.ReactElement;
  replyTo?: string;
  messageId?: string;
  idempotencyKey?: string;
  /** Extra headers, e.g. `X-Harly-Outbox-Id` for SMTP traceability or `List-Unsubscribe`. */
  headers?: Record<string, string>;
  /** Plain-text alternative. Rendered from `react` when omitted. */
  text?: string;
  attachments?: EmailAttachment[];
};

export type EmailAttachment = {
  filename: string;
  content: Buffer;
  contentType?: string;
};

export type SendEmailResult = {
  messageId?: string;
  /** The address the message was sent from (`Name <address>` or a bare address). */
  from?: string;
  /** The plain-text part that was sent, so callers can record what the recipient read. */
  text?: string;
};

/** The HTML of an email, for showing one without sending it. */
export async function renderEmailHtml(react: React.ReactElement): Promise<string> {
  const { render } = await import("@react-email/render");
  return render(react);
}

/** Plain-text version of an email, the same content a recipient without HTML sees. */
export async function renderEmailText(react: React.ReactElement): Promise<string> {
  const { render } = await import("@react-email/render");
  return render(react, { plainText: true });
}

/**
 * The provider may have accepted the message even though the caller never
 * heard back (a socket timed out or reset after the message was handed over).
 * Callers must not resend automatically: the email could arrive twice.
 */
export class DeliveryOutcomeUnknownError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "DeliveryOutcomeUnknownError";
  }
}

const AMBIGUOUS_SMTP_CODES = new Set(["ETIMEDOUT", "ECONNRESET", "ESOCKET", "EPIPE", "ECONNECTION"]);

/**
 * True when an SMTP connection failed without an answer from the server. That
 * leaves the outcome unknown only once the message was being handed over: the
 * sender also checks that `DATA` was sent, because nodemailer labels a refused
 * connection and one lost after the message with the same codes. A server reply
 * with a response code is definitive (the message was rejected).
 */
export function isAmbiguousSmtpError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { code, responseCode } = error as { code?: unknown; responseCode?: unknown };
  if (typeof responseCode === "number") return false;
  if (typeof code === "string" && AMBIGUOUS_SMTP_CODES.has(code)) return true;
  return /timed out|timeout|socket (closed|hang up)|connection (closed|reset)/i.test(error.message);
}

export type EmailSender = {
  /** The "From" this sender uses (`Name <address>` or a bare address). */
  from?: string;
  send(options: SendEmailOptions): Promise<SendEmailResult>;
  /**
   * Cheap connectivity/credentials check that doesn't send mail. Only
   * available for providers that support it (SMTP). Resend has no such
   * endpoint — callers should send a real test email instead.
   */
  verify?(): Promise<void>;
};

export type ResendProviderConfig = {
  provider: "resend";
  apiKey: string;
  from: string;
};

export type SmtpProviderConfig = {
  provider: "smtp";
  from: string;
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  /**
   * Resolves `host` to the address to connect to (and the name to check TLS
   * against) and may refuse it. The host is workspace-supplied, so the app uses
   * this to block internal addresses and to pin the connection to the validated
   * one, closing the DNS-rebinding window.
   */
  resolveHost?: (host: string) => Promise<{ host: string; servername: string }>;
};

export type EmailProviderConfig = ResendProviderConfig | SmtpProviderConfig;

function createResendSender(config: ResendProviderConfig): EmailSender {
  return {
    from: config.from,
    async send({ to, subject, react, text: providedText, replyTo, messageId, idempotencyKey, headers, attachments }) {
      const [{ render }, { Resend }] = await Promise.all([
        import("@react-email/render"),
        import("resend"),
      ]);
      const resend = new Resend(config.apiKey);
      const html = await render(react);
      const text = providedText ?? (await renderEmailText(react));

      const result = await resend.emails.send(
        {
          from: config.from,
          to,
          subject,
          html,
          text,
          replyTo,
          headers: messageId || headers ? { ...headers, ...(messageId ? { "Message-ID": messageId } : {}) } : undefined,
          attachments: attachments?.map((attachment) => ({
            filename: attachment.filename,
            content: attachment.content,
            contentType: attachment.contentType,
          })),
        },
        idempotencyKey ? { idempotencyKey } : undefined,
      );
      if (result.error) {
        throw new Error(
          `Resend rejected email (${result.error.name}): ${result.error.message}`,
        );
      }
      if (!result.data?.id) {
        throw new Error("Resend accepted the email without returning a message ID.");
      }
      return { messageId: result.data.id, from: config.from, text };
    },
  };
}

/**
 * Bounded waits. A hung server must not hold a stage move or the outbox worker
 * for nodemailer's default ten minutes.
 */
const SMTP_TIMEOUTS = {
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 20_000,
} as const;

/**
 * Watches the SMTP conversation for the server's go-ahead to `DATA`: no message
 * byte is sent before it, so a failure up to then is safe to retry. The reply is
 * matched by position, not by code: some servers answer `DATA` with 250 instead
 * of 354, and with PIPELINING the 250s for the sender and recipients arrive
 * after `DATA` was sent. Nothing is written anywhere: the entries hold addresses.
 */
function handoverLogger(onHandover: () => void) {
  const ignore = () => undefined;
  let awaitingReply = 0;
  let dataSent = false;
  return {
    level: ignore,
    trace: ignore,
    debug: (entry: unknown, message?: unknown) => {
      const { tnx } = (entry ?? {}) as { tnx?: unknown };
      const line = String(message ?? "");
      if (tnx === "client") {
        // The envelope starts a new count, whatever the login exchange looked like.
        awaitingReply = line.startsWith("MAIL FROM:") ? 1 : awaitingReply + 1;
        if (line === "DATA") dataSent = true;
      } else if (tnx === "server") {
        awaitingReply = Math.max(0, awaitingReply - 1);
        if (dataSent && (line.startsWith("3") || (awaitingReply === 0 && line.startsWith("2")))) onHandover();
      }
    },
    info: ignore,
    warn: ignore,
    error: ignore,
    fatal: ignore,
  };
}

function createSmtpSender(config: SmtpProviderConfig): EmailSender {
  async function transporter(onHandover?: () => void) {
    const { default: nodemailer } = await import("nodemailer");

    const target = config.resolveHost
      ? await config.resolveHost(config.host)
      : { host: config.host, servername: undefined };

    return nodemailer.createTransport({
      host: target.host,
      ...(target.servername ? { tls: { servername: target.servername } } : {}),
      port: config.port,
      secure: config.secure,
      auth: config.user ? { user: config.user, pass: config.pass } : undefined,
      ...SMTP_TIMEOUTS,
      ...(onHandover
        ? { transactionLog: true, logger: handoverLogger(onHandover) }
        : {}),
    });
  }

  return {
    from: config.from,
    async send({ to, subject, react, text: providedText, replyTo, messageId, headers, attachments }) {
      let handedOver = false;
      const [{ render }, transport] = await Promise.all([
        import("@react-email/render"),
        transporter(() => {
          handedOver = true;
        }),
      ]);
      const html = await render(react);
      const text = providedText ?? (await renderEmailText(react));

      let info: { messageId?: string };
      try {
        info = await transport.sendMail({
          from: config.from,
          to,
          subject,
          html,
          text,
          replyTo,
          messageId,
          headers,
          attachments: attachments?.map((attachment) => ({
            filename: attachment.filename,
            content: attachment.content,
            contentType: attachment.contentType,
          })),
        });
      } catch (error) {
        if (handedOver && isAmbiguousSmtpError(error)) {
          throw new DeliveryOutcomeUnknownError(
            `SMTP delivery was interrupted after the message was handed over (${(error as Error).message}).`,
            { cause: error },
          );
        }
        throw error;
      }
      return { messageId: info.messageId, from: config.from, text };
    },
    async verify() {
      const transport = await transporter();
      await transport.verify();
    },
  };
}

function envConfig(): EmailProviderConfig | null {
  const apiKey = process.env.RESEND_API_KEY;

  if (!apiKey) {
    return null;
  }

  const from = process.env.EMAIL_FROM ?? "Harly <noreply@harly.dev>";

  return { provider: "resend", apiKey, from };
}

/**
 * Create an email sender. Pass a workspace's bring-your-own provider config
 * to send on its behalf; omit it to fall back to the platform's
 * `RESEND_API_KEY`/`EMAIL_FROM` env vars. Returns null when neither is
 * available — callers should treat this as "sending is disabled".
 */
export function createEmailSender(
  config?: EmailProviderConfig | null,
): EmailSender | null {
  const resolved = config ?? envConfig();

  if (!resolved) {
    return null;
  }

  return resolved.provider === "resend"
    ? createResendSender(resolved)
    : createSmtpSender(resolved);
}
