import "server-only";

import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { getLocalUploadPath } from "@harly/storage";
import { isAutomaticMail } from "@harly/emails";
import { pinMailHost } from "@/lib/mailbox/host-policy";
import { sanitizeIntegrationError } from "@/features/integrations/health/model";
import { recordIntegrationFailure, recordIntegrationSuccess } from "@/features/integrations/health/repository";

import { applications, candidates, db, mailAttachments, mailMessages, mailThreads, mailboxes, advisoryLockSql } from "@harly/db";

import {
  afterInboundCandidateMessage,
  onInboundCandidateMessage,
  type InboundCandidateMessage,
} from "@/features/candidate-messages/inbound";
import { getMailboxConfig } from "@/lib/mailbox/config";
import { deleteThreadIfEmpty } from "@/lib/mail/canonical";
import { createLogger } from "@/lib/logger";
import { storage } from "@/lib/storage";
import { isUnstorableMessageError, withoutNulCharacters } from "@/lib/mailbox/message-text";
import { validateMailboxAttachment } from "@/lib/mailbox/attachments";
import { notifyInboundEmail } from "@/server/notify/inbox";
import { redactCandidateLinks } from "@/lib/candidate-link-redaction";

const log = createLogger("mailbox-sync");

export function normalizeSubject(subject: string) {
  return subject.replace(/^(?:(?:re|fw|fwd)\s*:\s*)+/i, "").trim().toLowerCase() || "(no subject)";
}

function address(value: unknown) {
  const item = Array.isArray(value) ? value[0] : value;
  if (!item || typeof item !== "object") return "";
  const addresses = "value" in item ? (item as { value?: Array<{ address?: string }> }).value : undefined;
  return addresses?.[0]?.address?.toLowerCase() ?? "";
}

function addresses(value: unknown): string[] {
  const items = Array.isArray(value) ? value : [value];
  return items.flatMap((item) => item && typeof item === "object" && "value" in item ? ((item as { value?: Array<{ address?: string }> }).value ?? []).map((entry) => entry.address).filter((entry): entry is string => Boolean(entry)) : []);
}

async function uploadAttachment(workspaceId: string, messageId: string, attachment: { filename?: string; contentType?: string; content: Buffer }) {
  const validation = validateMailboxAttachment({
    filename: attachment.filename,
    contentType: attachment.contentType,
    size: attachment.content.length,
  });
  if (!validation.ok) throw new Error(validation.error);
  const { filename, contentType } = validation;
  const key = `mailboxes/${workspaceId}/${messageId}/${filename}`;
  if ((process.env.STORAGE_PROVIDER ?? "local") === "local") {
    const target = getLocalUploadPath(key);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, attachment.content);
    return { filename, contentType, size: attachment.content.length, storageKey: key };
  }
  const upload = await storage.getPresignedUploadUrl({ key, contentType, contentLength: attachment.content.length });
  const response = await fetch(upload.uploadUrl, { method: "PUT", headers: { "Content-Type": contentType }, body: new Uint8Array(attachment.content).buffer });
  if (!response.ok) throw new Error(`Attachment upload failed (${response.status})`);
  return { filename, contentType, size: attachment.content.length, storageKey: key };
}

/** A reply-prefixed subject ("Re: ...") says the message answers something earlier. */
function isReplySubject(subject: string) {
  return /^\s*(?:re|aw|sv|vs)\s*:/i.test(subject);
}

/** How long an open thread can still adopt a reply by subject alone. */
const SUBJECT_MATCH_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Pick the thread a message belongs to. The headers decide: a message that
 * answers (In-Reply-To / References) a stored message joins that message's
 * thread. Only a reply-prefixed subject from the same person into a recent open
 * thread is matched by subject, as a fallback for clients that drop the
 * headers; any other message starts its own conversation, so two unrelated
 * emails with the same subject never merge.
 */
async function findOrCreateThread(input: { workspaceId: string; mailboxId: string; subject: string; participantEmail: string; inReplyTo?: string | null; references?: string | null; receivedAt: Date }) {
  const referenceIds = [input.inReplyTo, ...(input.references ?? "").split(/\s+/)].filter(Boolean) as string[];
  const referenced = referenceIds.length
    ? await db
        .select({ threadId: mailMessages.threadId, conversationId: mailThreads.conversationId })
        .from(mailMessages)
        .innerJoin(
          mailThreads,
          and(
            eq(mailThreads.id, mailMessages.threadId),
            eq(mailThreads.workspaceId, input.workspaceId),
          ),
        )
        .where(
          and(
            eq(mailMessages.workspaceId, input.workspaceId),
            or(...referenceIds.map((id) => eq(mailMessages.messageId, id))),
          ),
        )
        .limit(1)
    : [];
  if (referenced[0]) return referenced[0].threadId;
  const [candidate] = await db.select({ id: candidates.id }).from(candidates).where(and(eq(candidates.workspaceId, input.workspaceId), sql`lower(${candidates.email}) = ${input.participantEmail.toLowerCase()}`, isNull(candidates.deletedAt))).limit(1);
  const normalizedSubject = normalizeSubject(input.subject);
  if (isReplySubject(input.subject)) {
    const [matching] = await db
      .select({ id: mailThreads.id })
      .from(mailThreads)
      .where(
        and(
          eq(mailThreads.workspaceId, input.workspaceId),
          eq(mailThreads.mailboxId, input.mailboxId),
          eq(mailThreads.normalizedSubject, normalizedSubject),
          eq(mailThreads.participantEmail, input.participantEmail),
          eq(mailThreads.status, "open"),
          gt(mailThreads.lastMessageAt, new Date(input.receivedAt.getTime() - SUBJECT_MATCH_WINDOW_MS)),
        ),
      )
      .orderBy(desc(mailThreads.lastMessageAt))
      .limit(1);
    if (matching) return matching.id;
  }
  const [thread] = await db.insert(mailThreads).values({ workspaceId: input.workspaceId, mailboxId: input.mailboxId, source: "imap", subject: input.subject || "(No subject)", normalizedSubject, participantEmail: input.participantEmail || null, candidateId: candidate?.id ?? null, lastMessageAt: input.receivedAt }).returning({ id: mailThreads.id });
  return thread.id;
}

/**
 * Tell the team about a newly arrived reply. Skipped for mail the user already
 * read elsewhere, for old mail (the first sync imports history), and for
 * messages the mailbox sent itself.
 */
async function notifyTeamOfSyncedMessage(input: {
  workspaceId: string;
  threadId: string;
  messageId: string;
  fromEmail: string;
  mailboxAddress: string;
  subject: string;
  receivedAt: Date;
  seen: boolean;
}) {
  try {
    const RECENT_MS = 7 * 24 * 60 * 60 * 1000;
    if (input.seen || input.fromEmail === input.mailboxAddress.toLowerCase()) return;
    if (Date.now() - input.receivedAt.getTime() > RECENT_MS) return;
    const [thread] = await db
      .select({ candidateId: mailThreads.candidateId, applicationId: mailThreads.applicationId })
      .from(mailThreads)
      .where(and(eq(mailThreads.id, input.threadId), eq(mailThreads.workspaceId, input.workspaceId)))
      .limit(1);
    const [candidate] = thread?.candidateId
      ? await db
          .select({ firstName: candidates.firstName, lastName: candidates.lastName })
          .from(candidates)
          .where(and(eq(candidates.id, thread.candidateId), eq(candidates.workspaceId, input.workspaceId)))
          .limit(1)
      : [];
    const [application] = thread?.applicationId
      ? await db
          .select({ jobId: applications.jobId })
          .from(applications)
          .where(and(eq(applications.id, thread.applicationId), eq(applications.workspaceId, input.workspaceId)))
          .limit(1)
      : [];
    await notifyInboundEmail({
      workspaceId: input.workspaceId,
      jobId: application?.jobId ?? null,
      candidateId: thread?.candidateId ?? null,
      candidateName: candidate ? `${candidate.firstName} ${candidate.lastName}`.trim() : input.fromEmail,
      subject: input.subject,
      messageId: input.messageId,
      threadId: input.threadId,
    });
  } catch (error) {
    // A notification problem must never abort the sync: the message is already stored.
    log.warn({ error, threadId: input.threadId }, "could not notify the team of a synced reply");
  }
}

async function syncMailboxOnce(workspaceId: string): Promise<{ imported: number; skipped: number }> {
  const config = await getMailboxConfig(workspaceId);
  if (!config) return { imported: 0, skipped: 0 };
  const imapTarget = await pinMailHost(config.imap.host);
  const client = new ImapFlow({ host: imapTarget.host, servername: imapTarget.servername, port: config.imap.port, secure: config.imap.tls, auth: { user: config.imap.user, pass: config.imap.password }, logger: false });
  let imported = 0; let skipped = 0;
  let nonFatalError: string | null = null;
  try {
    await client.connect();
    const lock = await client.getMailboxLock(config.imap.folder);
    try {
      const mailbox = client.mailbox;
      if (!mailbox) throw new Error("IMAP source folder could not be opened.");
      const uidValidity = String(mailbox.uidValidity ?? "");
      const since = config.uidValidity === uidValidity ? config.lastUid + 1 : 1;
      // The highest UID this run actually looked at. The cursor advances to it and
      // never to the mailbox's current UIDNEXT: mail that arrives while this loop
      // runs has a higher UID, was not fetched yet, and must be picked up next time.
      let highestUid = config.uidValidity === uidValidity ? config.lastUid : 0;
      const importMessage = async ({ uid, source, flags }: { uid: number; source: Buffer; flags?: Set<string> }) => {
        const parsed = withoutNulCharacters(await simpleParser(source));
        const messageId = parsed.messageId?.trim() || null;
        const [duplicate] = await db
          .select({ id: mailMessages.id })
          .from(mailMessages)
          .innerJoin(
            mailThreads,
            and(
              eq(mailThreads.id, mailMessages.threadId),
              eq(mailThreads.workspaceId, workspaceId),
            ),
          )
          .where(
            and(
              eq(mailMessages.workspaceId, workspaceId),
              or(
                and(eq(mailThreads.mailboxId, config.id), eq(mailMessages.imapUid, uid)),
                ...(messageId ? [eq(mailMessages.messageId, messageId)] : []),
              ),
            ),
          )
          .limit(1);
        if (duplicate) { skipped++; return; }
        const receivedAt = parsed.date ?? new Date();
        const fromEmail = address(parsed.from) || "unknown@unknown";
        // A message the mailbox itself sent (a synced folder that holds Sent mail) is ours: it reads as
        // written by the team, is never unread, and never raises an alert.
        const sentByMailbox = fromEmail === config.address.toLowerCase();
        const participant = sentByMailbox ? address(parsed.to) : fromEmail;
        const seen = sentByMailbox || Boolean(flags?.has("\\Seen"));
        const references = Array.isArray(parsed.references) ? parsed.references.join(" ") : parsed.references ?? null;
        const threadId = await findOrCreateThread({ workspaceId, mailboxId: config.id, subject: parsed.subject ?? "", participantEmail: participant, inReplyTo: parsed.inReplyTo, references, receivedAt });
        const [owningThread] = await db
          .select({ candidateId: mailThreads.candidateId, applicationId: mailThreads.applicationId })
          .from(mailThreads)
          .where(and(eq(mailThreads.id, threadId), eq(mailThreads.workspaceId, workspaceId)))
          .limit(1);
        const insertMessage = (executor: Pick<typeof db, "insert">) =>
          executor.insert(mailMessages).values({ workspaceId, threadId, candidateId: owningThread?.candidateId ?? null, applicationId: owningThread?.applicationId ?? null, imapUid: uid, messageId, inReplyTo: parsed.inReplyTo ?? null, references, direction: sentByMailbox ? "outbound" : "inbound", fromEmail, toEmails: addresses(parsed.to), subject: parsed.subject ?? "(No subject)", textBody: redactCandidateLinks(parsed.text ?? ""), htmlBody: redactCandidateLinks(parsed.html || null), receivedAt, readAt: seen ? receivedAt : null }).returning({ id: mailMessages.id });
        const candidateId = sentByMailbox ? null : (owningThread?.candidateId ?? null);
        const inbound: Omit<InboundCandidateMessage, "messageId"> | null = candidateId
          ? { workspaceId, candidateId, applicationId: owningThread?.applicationId ?? null, threadId, channel: "mailbox", receivedAt, alreadyRead: seen, automatic: isAutomaticMail({ from: fromEmail, header: (name) => parsed.headerLines?.find((line) => line.key === name)?.line.replace(/^[^:]*:/, "") }) }
          : null;
        const [saved] = inbound
          ? await db.transaction(async (tx) => {
              const rows = await insertMessage(tx);
              await onInboundCandidateMessage({ ...inbound, messageId: rows[0]!.id }, tx);
              return rows;
            }).catch(async (error: unknown) => {
              await deleteThreadIfEmpty(workspaceId, threadId).catch(() => undefined);
              throw error;
            })
          : await insertMessage(db);
        if (inbound) await afterInboundCandidateMessage({ ...inbound, messageId: saved.id });
        const storedAttachments: Array<Awaited<ReturnType<typeof uploadAttachment>>> = [];
        try {
          for (const attachment of parsed.attachments) {
            storedAttachments.push(await uploadAttachment(workspaceId, saved.id, attachment));
          }
          if (storedAttachments.length > 0) {
            await db.insert(mailAttachments).values(
              storedAttachments.map((stored) => ({ workspaceId, messageId: saved.id, ...stored })),
            );
          }
        } catch (error) {
          await Promise.allSettled(storedAttachments.map(({ storageKey }) => storage.delete(storageKey)));
          nonFatalError = error instanceof Error ? `Attachment sync failed: ${error.message.slice(0, 900)}` : "Attachment sync failed.";
          log.warn({ messageId: saved.id, error: nonFatalError }, "mail attachment could not be stored; message was kept");
        }
        await db
          .update(mailThreads)
          .set({ lastMessageAt: receivedAt, ...(seen ? {} : { unreadCount: sql`${mailThreads.unreadCount} + 1` }) })
          .where(
            and(
              eq(mailThreads.id, threadId),
              eq(mailThreads.workspaceId, workspaceId),
            ),
          );
        await notifyTeamOfSyncedMessage({ workspaceId, threadId, messageId: messageId ?? saved.id, fromEmail, mailboxAddress: config.address, subject: parsed.subject ?? "", receivedAt, seen });
        imported++;
      };
      try {
        for await (const message of client.fetch(`${since}:*`, { uid: true, source: true, flags: true })) {
          if (!message.uid || !message.source) continue;
          try {
            await importMessage({ uid: message.uid, source: message.source, flags: message.flags });
          } catch (error) {
            // One message the database cannot store must not stop every later
            // one. Anything else (an outage, a lost connection) ends the run
            // before the cursor passes this message, so it is tried again.
            if (!isUnstorableMessageError(error)) throw error;
            skipped++;
            nonFatalError = `Message ${message.uid} could not be imported and was skipped.`;
            // The error is left out: it quotes the query, which holds the email.
            log.error({ mailboxId: config.id, imapUid: message.uid }, "synced message could not be stored; skipped");
          }
          highestUid = Math.max(highestUid, message.uid);
        }
      } catch (error) {
        // Keep the messages already handled; the outer handler records the error.
        await db.update(mailboxes).set({ uidValidity, lastUid: highestUid }).where(eq(mailboxes.id, config.id)).catch(() => undefined);
        throw error;
      }
      await db.update(mailboxes).set({ uidValidity, lastUid: highestUid, lastSyncedAt: new Date(), lastHealthyAt: new Date(), lastError: nonFatalError }).where(eq(mailboxes.id, config.id));
      await recordIntegrationSuccess(workspaceId, "mailbox");
    } finally { lock.release(); }
  } catch (error) {
    const lastError = error instanceof Error ? sanitizeIntegrationError(error) : "Mailbox synchronization failed";
    await db.update(mailboxes).set({ lastError }).where(eq(mailboxes.id, config.id));
    const refused = (error as { authenticationFailed?: boolean } | null)?.authenticationFailed;
    await recordIntegrationFailure(workspaceId, "mailbox", error, {
      ...(refused ? { kind: "auth" as const } : {}),
      message: refused ? "The mail server refused the login" : "The mailbox could not be synchronised",
    });
    throw error;
  } finally { await client.logout().catch(() => undefined); }
  return { imported, skipped };
}

/** Prevent settings actions and scheduler replicas from syncing one workspace concurrently. */
export async function syncMailbox(workspaceId: string): Promise<{ imported: number; skipped: number }> {
  const digest = createHash("sha256").update(`mailbox:${workspaceId}`).digest();
  const keyHi = digest.readInt32BE(0);
  const keyLo = digest.readInt32BE(4);
  const connection = await advisoryLockSql("mailbox").reserve();
  try {
    const [row] = await connection`
      select pg_try_advisory_lock(${keyHi}, ${keyLo}) as locked
    `;
    if (!row?.locked) return { imported: 0, skipped: 0 };
    try {
      return await syncMailboxOnce(workspaceId);
    } finally {
      await connection`select pg_advisory_unlock(${keyHi}, ${keyLo})`;
    }
  } finally {
    connection.release();
  }
}
