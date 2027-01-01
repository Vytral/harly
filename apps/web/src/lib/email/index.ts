import "server-only";

import type React from "react";

import {
  createEmailSender,
  DeliveryOutcomeUnknownError,
  type EmailSender,
  type EmailAttachment,
  type SendEmailResult,
} from "@harly/emails";

import { isDemoMode } from "@harly/config";

import { getWorkspaceEmailConfig } from "./config";
import { reportEmailDelivery } from "./health";
import { resolveSenderFromOverride } from "./sender-identity";
import { createLogger } from "@/lib/logger";
import { neutralSenderName } from "@/lib/email/candidate-sender";
import { formatMailbox } from "@/lib/email/display-name";
import { sanitizeDeliveryError } from "./delivery-warning";

const log = createLogger("email");

/*
 * Outbox dedupe contract. Every caller that queues an email in the outbox (the
 * enqueue function in ./outbox-processor) MUST pass a durable dedupe key that
 * names the real-world event: a retry of the same event reuses the key, and a
 * legitimate repeat of an identical payload gets a new key. Without a key the
 * outbox dedupes on a hash of the payload, which silently drops a second event
 * whose payload is identical, such as a re-move to the same stage or a
 * scheduled report with the same body. Key builders live in ./dedupe-keys.
 * enqueue-call-sites.test.ts fails on any call site that passes no key.
 */

export type SendEmailOptions = {
  to: string;
  subject: string;
  react: React.ReactElement;
  replyTo?: string;
  messageId?: string;
  idempotencyKey?: string;
  /** Extra headers, e.g. `List-Unsubscribe` and `X-Harly-Outbox-Id`. */
  headers?: Record<string, string>;
  /** Plain-text alternative; rendered from `react` when omitted. */
  text?: string;
  attachments?: EmailAttachment[];
};

/**
 * Resolve the email sender for a workspace: its own configured provider
 * (Resend or SMTP) when enabled, falling back to the platform's
 * RESEND_API_KEY/EMAIL_FROM env vars. Returns null when neither is available.
 *
 * `actorUserId`, when given, swaps the "From" for that recruiter's personal
 * virtual sender identity , but only once the workspace has configured its
 * own sending domain and that member has an identity provisioned. Otherwise
 * this is a no-op and behaves exactly as before.
 *
 * With `automatedCandidateMail` and a workspace that sends such mail as the
 * team, the workspace address is used under that name, never a person's.
 */
export async function getWorkspaceEmailSender(
  workspaceId: string,
  actorUserId?: string | null,
  automated?: { locale?: string },
): Promise<EmailSender | null> {
  const config = await getWorkspaceEmailConfig(workspaceId);
  const fromName =
    automated && config?.from
      ? await neutralSenderName(workspaceId, automated.locale)
      : undefined;
  const resolved =
    fromName && config?.from
      ? { ...config, from: formatMailbox(fromName, addressOf(config.from)) }
      : await resolveSenderFromOverride(workspaceId, actorUserId, config);
  return createEmailSender(resolved);
}

/** `"Acme <hiring@acme.com>"` or a bare address, to the address. */
function addressOf(from: string): string {
  return from.match(/<([^<>\s]+)>/)?.[1] ?? from.trim();
}

export type SendWorkspaceEmailOptions = {
  /** See `getWorkspaceEmailSender`. */
  automatedCandidateMail?: { locale?: string };
  /**
   * Let an unknown delivery outcome (the provider may have accepted the message)
   * propagate as `DeliveryOutcomeUnknownError` instead of collapsing into `false`.
   * Only callers that can record "do not resend" should set this.
   */
  rethrowUnknownOutcome?: boolean;
  /**
   * Called with why a send returned `false`, so the caller can record the real
   * cause: demo mode, no sender configured, or the provider's (sanitized) error.
   */
  onFailure?: (failure: SendWorkspaceEmailFailure) => void;
};

export type SendWorkspaceEmailFailure = {
  reason: "demo_mode" | "no_sender" | "provider_error";
  /** Short, sanitized text that is safe to store on an outbox row. */
  detail: string;
};

/**
 * Send an email on behalf of a workspace, using its own provider when
 * configured or the platform default otherwise. Returns whether the email
 * was actually sent (false when no sender is configured, or on failure).
 */
export async function sendWorkspaceEmail(
  workspaceId: string,
  options: SendEmailOptions,
  actorUserId?: string | null,
  sendOptions?: SendWorkspaceEmailOptions,
): Promise<SendEmailResult | false> {
  // Public demo: swallow all workspace-scoped outbound email.
  if (isDemoMode()) {
    log.info({ to: options.to, subject: options.subject }, "[email] Suppressed workspace send (demo mode)");
    sendOptions?.onFailure?.({ reason: "demo_mode", detail: "Email sending is disabled in demo mode." });
    return false;
  }

  const sender = await getWorkspaceEmailSender(
    workspaceId,
    actorUserId,
    sendOptions?.automatedCandidateMail,
  );
  if (!sender) {
    sendOptions?.onFailure?.({ reason: "no_sender", detail: "No configured workspace email sender." });
    return false;
  }

  try {
    const sent = await sender.send(options);
    await reportEmailDelivery(workspaceId);
    return sent;
  } catch (error) {
    if (!(error instanceof DeliveryOutcomeUnknownError)) await reportEmailDelivery(workspaceId, error);
    if (sendOptions?.rethrowUnknownOutcome && error instanceof DeliveryOutcomeUnknownError) {
      throw error;
    }
    log.error(error, "[email] Failed to send workspace email");
    sendOptions?.onFailure?.({
      reason: "provider_error",
      detail: `Provider error: ${sanitizeDeliveryError(error instanceof Error ? error.message : String(error))}`,
    });
    return false;
  }
}
