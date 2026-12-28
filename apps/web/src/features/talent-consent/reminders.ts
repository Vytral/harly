import "server-only";

import { sql } from "drizzle-orm";

import { db } from "@harly/db";

import { consentIsLive } from "@/features/candidates/retention-rules";
import { getWorkspaceEmailSender } from "@/lib/email";
import { enqueueEmailOutbox } from "@/lib/email/outbox-processor";

const BATCH = 200;

/**
 * One email before a consent lapses, a month ahead or halfway through a shorter
 * one. Saying nothing lets it lapse. Claimed and queued in one transaction, so
 * two runs send one.
 */
export async function remindExpiringConsents(): Promise<number> {
  const workspaces = (await db.execute(sql`
    select "organization_id" as id from "workspace_settings" where "talent_consent_months" is not null
  `)) as unknown as Array<{ id: string }>;
  let queued = 0;
  for (const { id: workspaceId } of workspaces) {
    // Without a sender nothing is claimed, so it goes once there is one.
    if (!(await getWorkspaceEmailSender(workspaceId))) continue;
    queued += await db.transaction(async (tx) => {
      const rows = (await tx.execute(sql`
        update "talent_consents" set "reminded_at" = now()
        where "id" in (
          select tc."id" from "talent_consents" tc
          inner join "candidates" c on c."id" = tc."candidate_id"
          where tc."workspace_id" = ${workspaceId} and ${consentIsLive("tc")} and tc."reminded_at" is null
            and tc."expires_at" - least(interval '30 days', (tc."expires_at" - tc."granted_at") / 2) <= now()
            and c."deleted_at" is null and c."anonymized_at" is null
          order by tc."expires_at"
          limit ${BATCH}
          for update of tc skip locked
        ) and "reminded_at" is null
        returning "id", "candidate_id", "locale",
          (select c."email" from "candidates" c where c."id" = "talent_consents"."candidate_id") as email
      `)) as unknown as Array<{ id: string; candidate_id: string; locale: string; email: string }>;
      for (const row of rows) {
        await enqueueEmailOutbox(
          workspaceId,
          "talent.consent.reminder",
          { candidateId: row.candidate_id, consentId: row.id, recipientEmail: row.email, recipientLocale: row.locale },
          `talent-consent-reminder:${row.id}`,
          undefined,
          tx as unknown as typeof db,
        );
      }
      return rows.length;
    });
  }
  return queued;
}
