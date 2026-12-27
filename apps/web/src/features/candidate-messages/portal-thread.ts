import "server-only";

import { createHash } from "node:crypto";

import { eq } from "drizzle-orm";

import { db, workspaceSettings } from "@harly/db";

import { formatMessageId } from "@/lib/email/message-id";

/**
 * What both sides of a portal conversation share: a mail thread per application
 * with `portal_at` set. It is the only mail a candidate ever reads in the portal.
 */

/** The portal notice that the team wrote. */
export const PORTAL_MESSAGE_NOTIFICATION = "message_received";

/** Messages are offered only when the portal is on and the workspace chose them. */
export async function portalMessagesEnabled(workspaceId: string): Promise<boolean> {
  const [row] = await db
    .select({
      portal: workspaceSettings.candidatePortalEnabled,
      messages: workspaceSettings.candidateMessagesEnabled,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return row?.portal === true && row.messages === true;
}

/*
 * The Message-ID says which application a message written in Harly belongs to.
 * It survives a change of the candidate's address and a merge of two records.
 */
export function candidateMessageId(applicationId: string, clientId: string): string {
  return formatMessageId(`portal.${applicationId}.${clientId}`);
}

/** The same compose sent twice has one id, so it is stored and emailed once. */
export function teamMessageId(applicationId: string, compose: readonly string[]): string {
  const hash = createHash("sha256").update(JSON.stringify(compose)).digest("hex").slice(0, 32);
  return formatMessageId(`portal-reply.${applicationId}.${hash}`);
}

export function isPortalMessageId(messageId: string | null, applicationId: string): boolean {
  return Boolean(
    messageId?.startsWith(`<portal.${applicationId}.`) ||
      messageId?.startsWith(`<portal-reply.${applicationId}.`),
  );
}
