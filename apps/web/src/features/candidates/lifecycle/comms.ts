import "server-only";

import { tableSection } from "./access-section";
import { and, eq, inArray, like, or, sql } from "drizzle-orm";

import { emailOutbox, notifications, subscriptions, teamEmailQueue } from "@harly/db";

import {
  cascade,
  excluded,
  handled,
  type CandidateLifecycle,
  type RemovalContext,
} from "./contract";
import { keep } from "./values";

/** Email queued about the candidate that says so in its subject columns. */
async function deleteOutboxOfSubject({ tx, workspaceId, candidateId, applicationIds }: RemovalContext) {
  await tx.delete(emailOutbox).where(
    and(
      eq(emailOutbox.workspaceId, workspaceId),
      or(
        eq(emailOutbox.candidateId, candidateId),
        applicationIds.length > 0 ? inArray(emailOutbox.applicationId, applicationIds) : undefined,
      ),
    ),
  );
}

/**
 * A delivery problem notice quotes the address and names no record, so the
 * address is what finds it.
 */
async function deleteDeliveryNotices({ tx, workspaceId, addresses }: RemovalContext) {
  if (addresses.length === 0) return;
  await tx.delete(notifications).where(
    and(
      eq(notifications.workspaceId, workspaceId),
      like(notifications.type, "email.%"),
      inArray(sql`lower(${notifications.metadata} -> 'copy' -> 'values' ->> 'recipient')`, addresses),
    ),
  );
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
      accessExport: handled,
    },
    notifications: {
      merge: excluded("staff notices; a link to the merged record redirects"),
      anonymize: handled,
      erase: handled,
      export: excluded("staff notices"),
      accessExport: excluded("derived: notices to teammates about records that are exported"),
    },
    team_email_queue: {
      merge: handled,
      anonymize: handled,
      erase: cascade("team_email_queue_candidate_id_candidates_id_fk"),
      export: excluded("staff email waiting to be batched: ids only"),
      accessExport: excluded("work queue of ids"),
    },
    subscriptions: {
      merge: handled,
      anonymize: excluded("which teammate follows the record: ids only"),
      erase: cascade("subscriptions_candidate_id_candidates_id_fk"),
      export: excluded("teammates' follow settings"),
      accessExport: excluded("which teammate follows the record: not data about the candidate"),
    },
  },
  // Automatic emails are not filed as messages: the queue is their only record.
  // The stored payload can hold sign-in links, so only its subject is read.
  accessExport(context) {
    const { workspaceId, candidateId, applicationIds } = context;
    return [
      tableSection(context, "emails", {
        table: emailOutbox,
        where: and(
          eq(emailOutbox.workspaceId, workspaceId),
          or(eq(emailOutbox.candidateId, candidateId), inArray(emailOutbox.applicationId, applicationIds)),
        ),
        columns: {
          kind: emailOutbox.kind,
          subject: sql<string | null>`${emailOutbox.payload}->>'subject'` as never,
          status: emailOutbox.status,
          createdAt: emailOutbox.createdAt,
          sendAt: emailOutbox.sendAt,
          sentAt: emailOutbox.sentAt,
        },
      }),
    ];
  },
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
    const { tx, workspaceId, candidateId } = context;
    await tx
      .delete(teamEmailQueue)
      .where(and(eq(teamEmailQueue.workspaceId, workspaceId), eq(teamEmailQueue.candidateId, candidateId)));
    await deleteOutboxOfSubject(context);
    await deleteDeliveryNotices(context);
  },
  async erase(context) {
    const { tx, workspaceId, addresses, relatedIds, payloads } = context;
    await deleteOutboxOfSubject(context);
    await deleteDeliveryNotices(context);
    await tx.delete(emailOutbox).where(
      and(
        eq(emailOutbox.workspaceId, workspaceId),
        or(
          sql`${emailOutbox.payload}::text ~ ${relatedIds.join("|")}`,
          // Quoted, so "ann@x.test" never matches "joann@x.test".
          ...addresses.map(
            (address) => sql`position(${JSON.stringify(address)} in lower(${emailOutbox.payload}::text)) > 0`,
          ),
        ),
      ),
    );
    await tx.delete(notifications).where(
      and(
        eq(notifications.workspaceId, workspaceId),
        // A workflow alert can name them and carry only its run's id.
        sql`(coalesce(${notifications.metadata}::text, '') || ' ' || coalesce(${notifications.href}, '')) ~ ${[...relatedIds, ...payloads.workflowRuns].join("|")}`,
      ),
    );
  },
};
