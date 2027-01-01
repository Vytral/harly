import { and, eq, isNull, sql } from "drizzle-orm";

import { candidates, db } from "@harly/db";

import { outboxMessageId } from "@/lib/email/message-id";
import { createLogger } from "@/lib/logger";
import { insertCanonicalMessage } from "@/lib/mail/canonical";
import { getHarlyPublicOrigin } from "@/lib/public-origin";

import type { Delivered } from "./define";

export const log = createLogger("email-outbox");

export function appBaseUrl(): string {
  return getHarlyPublicOrigin();
}

/**
 * Best-effort: record a candidate-facing outbound email in the canonical
 * conversation model (mail_threads/mail_messages) so it appears in the Inbox
 * and the candidate timeline, and so inbound replies thread onto it. Never
 * throws — the email was already sent; the conversation record is secondary
 * and must not roll back a successful delivery.
 */
export async function recordOutboundConversation(input: {
  workspaceId: string;
  toEmail: string;
  subject: string;
  /** What the provider accepted; its plain-text part is the record of what the candidate read. */
  delivered: Delivered;
  /** Used only when the provider result carries no text. */
  textBody?: string;
  outboxRowId: string;
  candidateId?: string | null;
  applicationId?: string | null;
}): Promise<void> {
  try {
    let candidateId = input.candidateId ?? null;
    if (!candidateId) {
      const [found] = await db
        .select({ id: candidates.id })
        .from(candidates)
        .where(
          and(
            eq(candidates.workspaceId, input.workspaceId),
            sql`lower(${candidates.email}) = ${input.toEmail.trim().toLowerCase()}`,
            isNull(candidates.deletedAt),
          ),
        )
        .limit(1);
      candidateId = found?.id ?? null;
    }
    if (!candidateId) return; // No candidate to thread onto; skip silently.

    const sentFrom =
      input.delivered.from ?? process.env.EMAIL_FROM ?? "noreply@harly.dev";
    const fromEmail = sentFrom.match(/<([^<>\s]+)>/)?.[1] ?? sentFrom.trim();
    await insertCanonicalMessage({
      workspaceId: input.workspaceId,
      source: "provider",
      mailboxId: null,
      subject: input.subject,
      participantEmail: input.toEmail,
      candidateId,
      applicationId: input.applicationId ?? null,
      direction: "outbound",
      fromEmail,
      toEmails: [input.toEmail],
      textBody: input.delivered.text ?? input.textBody ?? "",
      messageId: outboxMessageId(input.outboxRowId),
      receivedAt: new Date(),
      readAt: new Date(),
    });
  } catch (error) {
    log.warn(
      { error, outboxRowId: input.outboxRowId },
      "failed to record outbound conversation in canonical model",
    );
  }
}

export async function hasActiveCandidateRecipient(
  workspaceId: string,
  email: string,
): Promise<boolean> {
  return (await findActiveCandidateIdByEmail(workspaceId, email)) !== null;
}

export async function findActiveCandidateIdByEmail(
  workspaceId: string,
  email: string,
): Promise<string | null> {
  const [candidate] = await db
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, workspaceId),
        sql`lower(${candidates.email}) = ${email.trim().toLowerCase()}`,
        isNull(candidates.deletedAt),
      ),
    )
    .limit(1);
  return candidate?.id ?? null;
}

export async function hasActiveCandidateRecipientById(
  workspaceId: string,
  candidateId: string,
): Promise<boolean> {
  const [candidate] = await db
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, workspaceId),
        eq(candidates.id, candidateId),
        isNull(candidates.deletedAt),
      ),
    )
    .limit(1);
  return Boolean(candidate);
}
