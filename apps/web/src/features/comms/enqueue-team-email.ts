import "server-only";

import type { db } from "@harly/db";

import { enqueueEmailOutbox } from "@/lib/email/outbox-processor";

import type { CommsDatabase } from "./decide";
import type { EmailMode } from "./kinds";

export type TeamEmail = {
  workspaceId: string;
  userId: string;
  /** How the member wants it. `off` never reaches here. */
  mode: Exclude<EmailMode, "off">;
  /** The `email_outbox` kind and payload that send it on its own. */
  kind: string;
  payload: Record<string, unknown>;
  /** One per recipient and occurrence. */
  dedupeKey: string;
  actorId?: string | null;
  sendAt?: Date | null;
  database?: CommsDatabase;
};

/**
 * Every email to a member about hiring goes through here. There is no queue for
 * `batch` and `digest` yet, so they are sent like `now` rather than lost; the
 * queue replaces this body.
 */
export async function enqueueTeamEmail(email: TeamEmail): Promise<string> {
  return enqueueEmailOutbox(
    email.workspaceId,
    email.kind,
    email.payload,
    email.dedupeKey,
    email.actorId ?? undefined,
    email.database as typeof db | undefined,
    email.sendAt ? { sendAt: email.sendAt } : undefined,
  );
}
