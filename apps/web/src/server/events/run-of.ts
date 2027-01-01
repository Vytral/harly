import "server-only";

import { and, desc, eq } from "drizzle-orm";

import { db, emailOutbox, mailMessages, workflowRuns } from "@harly/db";

/**
 * Which automation run is behind something that happened later: a task it made,
 * an email it sent. Events report it, so a run cannot start its own automation
 * again through them.
 */

type Reader = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Effects are keyed `workflow:<run>:step:<n>` or `…:node:<id>`, with a suffix at times. */
const EFFECT_KEY = /^workflow:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):/i;

export async function runOfEffect(
  workspaceId: string,
  effectKey: string | null | undefined,
  database: Reader = db,
): Promise<string | undefined> {
  const runId = effectKey?.match(EFFECT_KEY)?.[1];
  if (!runId) return undefined;
  // A run that is gone cannot be traced, and dispatch waits for one that can.
  const [run] = await (database as typeof db)
    .select({ id: workflowRuns.id })
    .from(workflowRuns)
    .where(and(eq(workflowRuns.workspaceId, workspaceId), eq(workflowRuns.id, runId)));
  return run?.id;
}

const OUTBOX_ID = /^<([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})@/i;

/** The run that sent the last email of a conversation, if an automation did. */
export async function runBehindThread(
  workspaceId: string,
  threadId: string,
  database: Reader = db,
): Promise<string | undefined> {
  const [last] = await (database as typeof db)
    .select({ messageId: mailMessages.messageId })
    .from(mailMessages)
    .where(
      and(
        eq(mailMessages.workspaceId, workspaceId),
        eq(mailMessages.threadId, threadId),
        eq(mailMessages.direction, "outbound"),
      ),
    )
    .orderBy(desc(mailMessages.receivedAt))
    .limit(1);
  const outboxId = last?.messageId?.match(OUTBOX_ID)?.[1];
  if (!outboxId) return undefined;
  const [sent] = await (database as typeof db)
    .select({ dedupeKey: emailOutbox.dedupeKey })
    .from(emailOutbox)
    .where(and(eq(emailOutbox.workspaceId, workspaceId), eq(emailOutbox.id, outboxId)));
  return runOfEffect(workspaceId, sent?.dedupeKey, database);
}
