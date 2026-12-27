import "server-only";

import type { MailboxConfig } from "@/lib/mailbox/config";
import { pinMailHost } from "@/lib/mailbox/host-policy";

/** A reply sent from the connected mailbox, so the answer comes back to it. */
export type MailboxReply = {
  to: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: Array<{ filename: string; content: Buffer; contentType?: string }>;
  inReplyTo?: string;
  messageId: string;
};

/** The Message-ID the server accepted the reply under. */
export async function sendThroughMailbox(config: MailboxConfig, reply: MailboxReply): Promise<string> {
  const { default: nodemailer } = await import("nodemailer");
  const target = await pinMailHost(config.smtp.host);
  const transport = nodemailer.createTransport({ host: target.host, tls: { servername: target.servername }, port: config.smtp.port, secure: config.smtp.tls, auth: { user: config.smtp.user, pass: config.smtp.password } });
  const info = await transport.sendMail({
    from: config.address,
    to: reply.to,
    subject: reply.subject,
    text: reply.text,
    html: reply.html || undefined,
    attachments: reply.attachments,
    inReplyTo: reply.inReplyTo,
    references: reply.inReplyTo,
    messageId: reply.messageId,
  });
  return info.messageId || reply.messageId;
}

/** File the copy in the mailbox's Sent folder. False when that did not work. */
export async function fileSentCopy(config: MailboxConfig, reply: MailboxReply): Promise<boolean> {
  if (!config.smtp.sentFolder) return true;
  const { ImapFlow } = await import("imapflow");
  const raw = Buffer.from([`From: ${config.address}`, `To: ${reply.to}`, `Subject: ${reply.subject}`, `Message-ID: ${reply.messageId}`, reply.inReplyTo ? `In-Reply-To: ${reply.inReplyTo}` : "", "Content-Type: text/plain; charset=utf-8", "", reply.text].filter(Boolean).join("\r\n"));
  try {
    const target = await pinMailHost(config.imap.host);
    const client = new ImapFlow({ host: target.host, servername: target.servername, port: config.imap.port, secure: config.imap.tls, auth: { user: config.imap.user, pass: config.imap.password }, logger: false });
    try { await client.connect(); await client.append(config.smtp.sentFolder, raw); } finally { await client.logout().catch(() => undefined); }
    return true;
  } catch {
    return false;
  }
}
