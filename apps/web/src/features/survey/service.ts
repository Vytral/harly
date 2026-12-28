import "server-only";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import {
  applications,
  candidateSurveyInvites,
  candidates,
  db,
  workspaceSettings,
} from "@harly/db";

import { rejectionNotices, rejectionTold } from "@/features/portal/rejection-visibility";
import { getWorkspaceEmailSender } from "@/lib/email";
import { enqueueEmailOutbox } from "@/lib/email/outbox-processor";

/**
 * The optional survey after an application ends. An invitation knows the
 * application; the answers never do.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | Tx;

export type SurveyOutcome = "rejected" | "withdrawn" | "hired";
const OUTCOMES: readonly string[] = ["rejected", "withdrawn", "hired"] satisfies SurveyOutcome[];

/** How long after the outcome the invitation is due. */
const DELAY_DAYS = 3;
/** An invitation not sent by then is dropped: nobody is asked about old news. */
const STALE_DAYS = 30;
const BATCH = 200;

export async function surveyEnabled(workspaceId: string, executor: Executor = db): Promise<boolean> {
  const [row] = await executor
    .select({ enabled: workspaceSettings.candidateSurveyEnabled })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return row?.enabled === true;
}

/**
 * Called in the transaction that changes an application's status. Only outcomes
 * reached while the survey is on are invited, so turning it on asks nobody
 * about the past. An outcome undone before the email left takes it back.
 */
export async function noteOutcomeForSurvey(
  tx: Tx,
  workspaceId: string,
  applicationId: string,
  status: string,
): Promise<void> {
  if (!OUTCOMES.includes(status)) {
    await tx
      .delete(candidateSurveyInvites)
      .where(and(eq(candidateSurveyInvites.applicationId, applicationId), isNull(candidateSurveyInvites.sentAt)));
    return;
  }
  if (!(await surveyEnabled(workspaceId, tx))) return;
  const sendAfter = sql`now() + make_interval(days => ${DELAY_DAYS})`;
  await tx
    .insert(candidateSurveyInvites)
    .values({ workspaceId, applicationId, sendAfter })
    .onConflictDoUpdate({
      target: candidateSurveyInvites.applicationId,
      set: { sendAfter },
      setWhere: isNull(candidateSurveyInvites.sentAt),
    });
}

/**
 * Whether the candidate may be told or asked about this outcome now: `wait`
 * while a rejection is still held, `never` when they will not hear of it.
 */
export async function outcomeVisible(
  workspaceId: string,
  applicationId: string,
  status: string,
  executor: Executor = db,
): Promise<"yes" | "wait" | "never"> {
  if (!OUTCOMES.includes(status)) return "never";
  if (status !== "rejected") return "yes";
  const notice = (await rejectionNotices(workspaceId, [applicationId], executor)).get(applicationId);
  if (!notice) return "yes";
  const told = rejectionTold(notice);
  return told === "told" ? "yes" : told === "waiting" ? "wait" : "never";
}

/**
 * Sends what is due. Each invitation is claimed and queued in one transaction,
 * and what may be said is read again now, not when it was scheduled.
 */
export async function sendDueSurveys(): Promise<number> {
  const workspaces = (await db.execute(sql`
    select "organization_id" as id from "workspace_settings" where "candidate_survey_enabled" = true
  `)) as unknown as Array<{ id: string }>;
  let sent = 0;
  for (const { id: workspaceId } of workspaces) {
    if (!(await getWorkspaceEmailSender(workspaceId))) continue;
    sent += await db.transaction(async (tx) => {
      const due = (await tx.execute(sql`
        select i."id" as id, i."application_id" as application_id,
          a."status" as status, c."id" as candidate_id, c."email" as email, c."preferred_email_locale" as locale,
          (c."deleted_at" is not null or c."anonymized_at" is not null) as gone,
          i."send_after" < now() - make_interval(days => ${STALE_DAYS}) as stale
        from "candidate_survey_invites" i
        inner join "applications" a on a."id" = i."application_id"
        inner join "candidates" c on c."id" = a."candidate_id"
        where i."workspace_id" = ${workspaceId} and i."sent_at" is null and i."send_after" <= now()
        order by i."send_after"
        limit ${BATCH}
        for update of i skip locked
      `)) as unknown as Array<{
        id: string;
        application_id: string;
        status: string;
        candidate_id: string;
        email: string;
        locale: string | null;
        gone: boolean;
        stale: boolean;
      }>;
      const drop: string[] = [];
      const wait: string[] = [];
      let queued = 0;
      for (const row of due) {
        const visible =
          row.gone || row.stale ? "never" : await outcomeVisible(workspaceId, row.application_id, row.status, tx);
        if (visible === "never") drop.push(row.id);
        else if (visible === "wait") wait.push(row.id);
        else {
          await tx
            .update(candidateSurveyInvites)
            .set({ sentAt: sql`now()` })
            .where(eq(candidateSurveyInvites.id, row.id));
          await enqueueEmailOutbox(
            workspaceId,
            "survey.invitation",
            {
              applicationId: row.application_id,
              candidateId: row.candidate_id,
              recipientEmail: row.email,
              recipientLocale: row.locale,
            },
            `survey:${row.application_id}`,
            undefined,
            tx as unknown as typeof db,
          );
          queued += 1;
        }
      }
      if (drop.length > 0) await tx.delete(candidateSurveyInvites).where(inArray(candidateSurveyInvites.id, drop));
      if (wait.length > 0) {
        await tx
          .update(candidateSurveyInvites)
          .set({ sendAfter: sql`now() + interval '1 day'` })
          .where(inArray(candidateSurveyInvites.id, wait));
      }
      return queued;
    });
  }
  return sent;
}

/** The application an answer link is about, while the person may still be asked. */
export async function surveyTarget(
  workspaceId: string,
  applicationId: string | null,
  executor: Executor = db,
): Promise<{ jobId: string; status: SurveyOutcome } | null> {
  if (!applicationId || !(await surveyEnabled(workspaceId, executor))) return null;
  const [row] = await executor
    .select({ jobId: applications.jobId, status: applications.status })
    .from(applications)
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .where(
      and(
        eq(applications.id, applicationId),
        eq(applications.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
        isNull(candidates.anonymizedAt),
      ),
    )
    .limit(1);
  if (!row || (await outcomeVisible(workspaceId, applicationId, row.status, executor)) !== "yes") return null;
  return { jobId: row.jobId, status: row.status as SurveyOutcome };
}

/** Anonymous answers older than the applicants' retention period go, whole months at a time. */
export async function purgeOldSurveyResponses(): Promise<number> {
  const rows = (await db.execute(sql`
    delete from "candidate_survey_responses" r using "workspace_settings" s
    where r."workspace_id" = s."organization_id" and s."data_retention_enabled" = true
      and r."month" < date_trunc('month', now() - make_interval(months => s."data_retention_applicants_months"))
    returning r."id"
  `)) as unknown as unknown[];
  return rows.length;
}
