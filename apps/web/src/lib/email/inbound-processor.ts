import "server-only";

import { and, eq, isNull, sql } from "drizzle-orm";
import type { CanonicalInboundEmail } from "@harly/emails";

import {
  applications,
  candidates,
  db,
  jobs,
  mailAttachments,
} from "@harly/db";

import {
  afterInboundCandidateMessage,
  onInboundCandidateMessage,
  type InboundCandidateMessage,
} from "@/features/candidate-messages/inbound";
import { createLogger } from "@/lib/logger";
import { validateMailboxAttachment } from "@/lib/mailbox/attachments";
import { storage } from "@/lib/storage";
import { notifyInboundEmail } from "@/server/notify/inbox";
import {
  insertCanonicalMessage,
  legacyMailFingerprint,
} from "@/lib/mail/canonical";
import { htmlToPlainText } from "@/lib/mail/html-text";
import { keepAlive } from "@harly/db/background";

const log = createLogger("inbound-email");

const TOKEN_RE = /reply\+([^@]+)@/i;

function extractToken(addresses: string[]): string | null {
  for (const address of addresses) {
    const match = address.match(TOKEN_RE);
    if (match?.[1]) return match[1];
  }
  return null;
}

type AttachmentMeta = {
  filename: string;
  contentType: string;
  size: number;
  storageKey: string;
};

async function storeAttachments(
  workspaceId: string,
  applicationId: string,
  email: CanonicalInboundEmail,
  messageKey: string,
): Promise<AttachmentMeta[]> {
  const stored: AttachmentMeta[] = [];

  for (const attachment of email.attachments) {
    // Public email senders are untrusted: validate size, content type and
    // sanitize the filename before it ever reaches storage (mirrors the IMAP
    // mailbox path). Without this, anyone could drive unbounded storage writes
    // or smuggle a hostile filename into the object key.
    const validation = validateMailboxAttachment({
      filename: attachment.filename,
      contentType: attachment.contentType,
      size: attachment.content.length,
    });
    if (!validation.ok) {
      log.warn(
        { filename: attachment.filename, reason: validation.error },
        "inbound attachment rejected",
      );
      continue;
    }

    const key = `inbound/${workspaceId}/${applicationId}/${messageKey}/${validation.filename}`;
    // Write through the storage adapter. A presigned URL is relative on local
    // storage, so fetching it from the server silently dropped the attachment.
    try {
      await storage.put(key, attachment.content, validation.contentType);
    } catch (error) {
      log.error(error, "inbound attachment upload failed");
      continue;
    }

    stored.push({
      filename: validation.filename,
      contentType: validation.contentType,
      size: attachment.content.length,
      storageKey: key,
    });
  }

  return stored;
}

async function persistInboundAttachments(input: {
  workspaceId: string;
  applicationId: string;
  messageId: string;
  messageKey: string;
  email: CanonicalInboundEmail;
}) {
  if (input.email.attachments.length === 0) return;
  const attachments = await storeAttachments(
    input.workspaceId,
    input.applicationId,
    input.email,
    input.messageKey,
  );
  if (attachments.length === 0) return;

  // Provider retries can arrive after the canonical message was committed but
  // before attachment storage finished. Reconcile only missing deterministic
  // keys so a retry repairs the message without duplicating its attachments.
  const existing = await db
    .select({ storageKey: mailAttachments.storageKey })
    .from(mailAttachments)
    .where(
      and(
        eq(mailAttachments.workspaceId, input.workspaceId),
        eq(mailAttachments.messageId, input.messageId),
      ),
    )
    .limit(1_000);
  const existingKeys = new Set(existing.map((attachment) => attachment.storageKey));
  const missing = attachments.filter(
    (attachment) => !existingKeys.has(attachment.storageKey),
  );
  if (missing.length > 0) {
    await db.insert(mailAttachments).values(
      missing.map((attachment) => ({
        workspaceId: input.workspaceId,
        messageId: input.messageId,
        ...attachment,
      })),
    );
  }
}

/** The bare lowercase address of a `Name <address>` sender. */
export function senderAddress(from: string): string {
  const match = from.match(/<([^<>\s]+)>/);
  return (match ? match[1]! : from).trim().toLowerCase();
}

type InboundTarget = {
  candidateId: string | null;
  applicationId: string | null;
  jobId: string | null;
  candidateName: string;
};

/**
 * The application a reply belongs to, from the `reply+token` address it was
 * sent to. Null when the message carries no token or the token matches nothing.
 */
async function findTargetByToken(
  email: CanonicalInboundEmail,
  workspaceId: string,
): Promise<InboundTarget | null> {
  const token = extractToken(email.to);
  if (!token) return null;
  const [application] = await db
    .select({
      id: applications.id,
      candidateId: applications.candidateId,
      jobId: applications.jobId,
      candidateFirstName: candidates.firstName,
      candidateLastName: candidates.lastName,
    })
    .from(applications)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, applications.candidateId),
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      jobs,
      and(
        eq(jobs.id, applications.jobId),
        eq(jobs.workspaceId, workspaceId),
        isNull(jobs.deletedAt),
      ),
    )
    .where(
      and(
        eq(applications.inboundToken, token),
        eq(applications.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (!application) {
    log.warn("inbound email: no application matches the reply token");
    return null;
  }
  return {
    candidateId: application.candidateId,
    applicationId: application.id,
    jobId: application.jobId,
    candidateName: [application.candidateFirstName, application.candidateLastName]
      .filter((part): part is string => Boolean(part))
      .join(" ")
      .trim(),
  };
}

/**
 * The candidate a message without a usable token came from, matched on the
 * sender address. Only an unambiguous match counts: two candidates sharing an
 * address, or none, leave the message unlinked for a person to place. A From
 * header is trivially forged, so the sender is only trusted when the provider
 * reported a passing authentication verdict; otherwise the message stays
 * unlinked rather than landing on someone else's record.
 */
async function findTargetBySender(
  email: CanonicalInboundEmail,
  workspaceId: string,
): Promise<InboundTarget | null> {
  if (email.senderAuthenticated !== true) return null;
  const address = senderAddress(email.from);
  if (!address) return null;
  const matches = await db
    .select({
      id: candidates.id,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
    })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, workspaceId),
        sql`lower(${candidates.email}) = ${address}`,
        isNull(candidates.deletedAt),
      ),
    )
    .limit(2);
  if (matches.length !== 1) return null;
  const candidate = matches[0]!;

  // Link the application only when the candidate has exactly one: with several
  // open applications a guess would put the reply on the wrong job.
  const candidateApplications = await db
    .select({ id: applications.id, jobId: applications.jobId })
    .from(applications)
    .innerJoin(
      jobs,
      and(
        eq(jobs.id, applications.jobId),
        eq(jobs.workspaceId, workspaceId),
        isNull(jobs.deletedAt),
      ),
    )
    .where(
      and(
        eq(applications.workspaceId, workspaceId),
        eq(applications.candidateId, candidate.id),
      ),
    )
    .limit(2);
  const only = candidateApplications.length === 1 ? candidateApplications[0]! : null;
  return {
    candidateId: candidate.id,
    applicationId: only?.id ?? null,
    jobId: only?.jobId ?? null,
    candidateName: [candidate.firstName, candidate.lastName].filter(Boolean).join(" ").trim(),
  };
}

/**
 * Store a canonical inbound email and tell the team. The message is routed to:
 *
 * 1. the application named by the `reply+token` address Harly puts in Reply-To;
 * 2. else the one candidate whose address sent it (a reply from a mail client
 *    that dropped the Reply-To, or an email written from scratch);
 * 3. else nobody: the message is kept as an unlinked thread in the Inbox so it
 *    is never lost, and a person links it to a candidate.
 */
export async function processInboundEmail(
  email: CanonicalInboundEmail,
  workspaceId: string,
): Promise<void> {
  const target =
    (await findTargetByToken(email, workspaceId)) ??
    (await findTargetBySender(email, workspaceId));
  const candidateId = target?.candidateId ?? null;
  const applicationId = target?.applicationId ?? null;
  const fromAddress = senderAddress(email.from);
  // Many clients send HTML only; the conversation reads the text part, so an
  // empty one is filled from the HTML instead of showing a blank message.
  const textBody = email.textBody.trim()
    ? email.textBody
    : email.htmlBody
      ? htmlToPlainText(email.htmlBody)
      : "";

  const messageId =
    email.messageId ||
    legacyMailFingerprint({
      workspaceId,
      candidateId: candidateId ?? `unlinked:${fromAddress}`,
      applicationId,
      direction: "inbound",
      fromEmail: email.from,
      toEmails: email.to,
      subject: email.subject,
      body: textBody,
      createdAt: email.receivedAt,
    });
  const inbound = (messageRowId: string, threadId: string): InboundCandidateMessage | null =>
    candidateId
      ? {
          workspaceId,
          candidateId,
          applicationId,
          threadId,
          messageId: messageRowId,
          channel: "provider",
          receivedAt: email.receivedAt,
          alreadyRead: false,
          automatic: email.automatic,
        }
      : null;
  const inserted = await insertCanonicalMessage({
    workspaceId,
    source: "legacy-webhook",
    candidateId,
    applicationId,
    subject: email.subject,
    participantEmail: fromAddress || email.from,
    inReplyTo: email.inReplyTo,
    references: email.references?.join(" ") ?? null,
    receivedAt: email.receivedAt,
    messageId,
    direction: "inbound",
    fromEmail: email.from,
    toEmails: email.to,
    textBody,
    ...(candidateId
      ? {
          onStored: (tx, stored) =>
            onInboundCandidateMessage(inbound(stored.id, stored.threadId)!, tx),
        }
      : {}),
  });
  // Before the attachments: if storing them fails, the retry finds a duplicate.
  const message = inbound(inserted.messageId, inserted.threadId);
  if (message && !inserted.duplicate) await afterInboundCandidateMessage(message);

  const attachmentScope = applicationId ?? candidateId ?? "unlinked";
  await persistInboundAttachments({
    workspaceId,
    applicationId: attachmentScope,
    messageId: inserted.messageId,
    messageKey: messageId,
    email,
  });
  if (inserted.duplicate) {
    log.info({ messageId }, "inbound email: duplicate skipped");
    return;
  }

  // A notification failure must never make a verified provider retry the
  // inbound message. The reply is already durable at this point.
  keepAlive(notifyInboundEmail({
    workspaceId,
    jobId: target?.jobId ?? null,
    candidateId,
    candidateName: target?.candidateName || email.from,
    subject: email.subject,
    messageId,
    threadId: inserted.threadId,
  }), "notifyInboundEmail");

  const { revalidatePath } = await import("next/cache");
  if (candidateId) revalidatePath(`/dashboard/candidates/${candidateId}`);
  revalidatePath("/dashboard/inbox");
  revalidatePath("/dashboard", "layout");
}
