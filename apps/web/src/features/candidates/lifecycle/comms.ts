import "server-only";

import { and, eq, inArray, or, sql } from "drizzle-orm";

import { emailOutbox, notifications, subscriptions, teamEmailQueue } from "@harly/db";

import {
  cascade,
  excluded,
  handled,
  type CandidateLifecycle,
  type PayloadSource,
  type RemovalContext,
} from "./contract";
import { keep } from "./values";

const OUTBOX: PayloadSource = {
  name: "emailOutbox",
  table: emailOutbox,
  columns: [emailOutbox.payload],
  addresses: true,
};

/** Queued and sent email about the candidate: by its subject columns and by its content. */
async function deleteOutbox({ tx, workspaceId, candidateId, applicationIds, mentions }: RemovalContext) {
  await tx.delete(emailOutbox).where(
    and(
      eq(emailOutbox.workspaceId, workspaceId),
      or(
        eq(emailOutbox.candidateId, candidateId),
        applicationIds.length > 0 ? inArray(emailOutbox.applicationId, applicationIds) : undefined,
      ),
    ),
  );
  await tx.delete(emailOutbox).where(mentions(OUTBOX));
}

/** Email, notifications and staff follow state (design 01). */
export const commsLifecycle: CandidateLifecycle = {
  domain: "comms",
  tables: {
    email_outbox: {
      merge: handled,
      anonymize: handled,
      erase: handled,
      export: excluded("delivery queue; correspondence is exported as messages"),
    },
    notifications: {
      merge: excluded("staff notices; a link to the merged record redirects"),
      anonymize: handled,
      erase: handled,
      export: excluded("staff notices"),
    },
    team_email_queue: {
      merge: handled,
      anonymize: handled,
      erase: cascade("team_email_queue_candidate_id_candidates_id_fk"),
      export: excluded("staff email waiting to be batched: ids only"),
    },
    subscriptions: {
      merge: handled,
      anonymize: excluded("which teammate follows the record: ids only"),
      erase: cascade("subscriptions_candidate_id_candidates_id_fk"),
      export: excluded("teammates' follow settings"),
    },
  },
  payloads: [OUTBOX],
  async merge({ tx, workspaceId, survivorId, duplicateId }) {
    await tx
      .update(emailOutbox)
      .set({ candidateId: survivorId, updatedAt: keep(emailOutbox.updatedAt) })
      .where(and(eq(emailOutbox.workspaceId, workspaceId), eq(emailOutbox.candidateId, duplicateId)));
    await tx
      .update(teamEmailQueue)
      .set({ candidateId: survivorId })
      .where(and(eq(teamEmailQueue.workspaceId, workspaceId), eq(teamEmailQueue.candidateId, duplicateId)));
    // One follow state per teammate: the survivor's wins.
    await tx.execute(sql`
      delete from subscriptions dup using subscriptions kept
      where dup.candidate_id = ${duplicateId} and kept.candidate_id = ${survivorId}
        and dup.user_id = kept.user_id
    `);
    await tx
      .update(subscriptions)
      .set({ candidateId: survivorId })
      .where(and(eq(subscriptions.workspaceId, workspaceId), eq(subscriptions.candidateId, duplicateId)));
  },
  async anonymize(context) {
    const { tx, workspaceId, candidateId, relatedIds } = context;
    await tx
      .delete(teamEmailQueue)
      .where(and(eq(teamEmailQueue.workspaceId, workspaceId), eq(teamEmailQueue.candidateId, candidateId)));
    await deleteOutbox(context);
    await tx.delete(notifications).where(
      and(
        eq(notifications.workspaceId, workspaceId),
        sql`(coalesce(${notifications.metadata}::text, '') || ' ' || coalesce(${notifications.href}, '')) ~ ${relatedIds.join("|")}`,
      ),
    );
  },
  async erase(context) {
    const { tx, workspaceId, candidateId, applicationIds } = context;
    await deleteOutbox(context);
    await tx.delete(notifications).where(
      and(
        eq(notifications.workspaceId, workspaceId),
        sql`coalesce(${notifications.metadata}::text, '') ~ ${[candidateId, ...applicationIds].join("|")}`,
      ),
    );
  },
};
