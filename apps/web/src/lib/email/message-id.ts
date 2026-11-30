import "server-only";

import { randomUUID } from "node:crypto";

import { getHarlyPublicOrigin } from "@/lib/public-origin";

/**
 * Domain used on the right-hand side of every Message-ID Harly generates.
 * Mail filters penalize ids on a made-up domain, so it is the host of the
 * deployment's public URL. The value is deterministic for a deployment, so an
 * id derived from a row id stays the same across retries.
 */
export function messageIdDomain(): string {
  try {
    return new URL(getHarlyPublicOrigin()).hostname || "localhost";
  } catch {
    return "localhost";
  }
}

/** `<localPart@domain>` for a stable local part such as an outbox row id. */
export function formatMessageId(localPart: string): string {
  return `<${localPart}@${messageIdDomain()}>`;
}

/** A fresh, globally unique Message-ID. */
export function generateMessageId(): string {
  return formatMessageId(randomUUID());
}

/** Deterministic Message-ID for an outbox row; the same id is used for SMTP headers and the conversation record. */
export function outboxMessageId(outboxId: string): string {
  return formatMessageId(outboxId);
}
