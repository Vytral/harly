import "server-only";

import { sql } from "drizzle-orm";

import { db, rateLimitBuckets } from "@harly/db";

import { notify } from "@/features/comms/notify";
import { createLogger } from "@/lib/logger";

import { deadline, TICK_BATCH, type TickOptions } from "./tick";

/**
 * Interviews that are still ahead and name somebody who can no longer attend:
 * removed, gone, or suspended. Whoever runs hiring for the job is told once per
 * interview and person, whichever way they left.
 */

const log = createLogger("unavailable-interviewers");

type Row = {
  interview_id: string;
  workspace_id: string;
  application_id: string;
  candidate_id: string;
  candidate_name: string;
  job_title: string;
  masked: boolean;
  user_id: string;
  starts: number;
};

export async function notifyUnavailableInterviewers(options: TickOptions = {}): Promise<number> {
  const now = options.now ?? new Date();
  const spent = deadline(options);
  const rows = (await db.execute(sql`
    select * from (
      select i."id" as "interview_id", i."workspace_id", i."application_id", i."candidate_id",
        trim(c."first_name" || ' ' || c."last_name") as "candidate_name", j."title" as "job_title",
        coalesce(ws."ai_resume_anonymization", false) as "masked",
        people."user_id", floor(extract(epoch from i."scheduled_at"))::bigint as "starts",
        row_number() over (partition by i."workspace_id" order by i."scheduled_at") as "turn"
      from "interviews" i
      join "candidates" c on c."id" = i."candidate_id" and c."deleted_at" is null
      join "jobs" j on j."id" = i."job_id" and j."deleted_at" is null
      left join "workspace_settings" ws on ws."organization_id" = i."workspace_id"
      join lateral (
        select i."interviewer_id" as "user_id" where i."interviewer_id" is not null
        union
        select p."user_id" from "interview_participants" p
        where p."interview_id" = i."id" and p."role" <> 'observer'
      ) people on true
      where i."status" = 'scheduled' and i."scheduled_at" > ${now.toISOString()}::timestamptz
        and not exists (
          select 1 from "member" m
          where m."organization_id" = i."workspace_id" and m."user_id" = people."user_id" and m."status" = 'active'
        )
        -- Already told.
        and not exists (
          select 1 from "rate_limit_buckets" b
          where b."key" = 'interviewer-gone:' || i."id"::text || ':' || floor(extract(epoch from i."scheduled_at"))::bigint || ':' || people."user_id"
        )
        ${options.only ? sql`and i."workspace_id" = ${options.only.workspaceId}` : sql``}
    ) due
    order by "turn", "starts"
    limit ${options.limit ?? TICK_BATCH}
  `)) as unknown as Row[];

  let told = 0;
  for (const row of rows) {
    if (spent()) break;
    try {
      // The claim and the notice commit together: of two runs one tells, and a crash loses neither.
      told += await db.transaction(async (tx) => {
        const key = `interviewer-gone:${row.interview_id}:${row.starts}:${row.user_id}`;
        const claimed = await tx
          .insert(rateLimitBuckets)
          .values({ key, count: 1, resetAt: now, updatedAt: now })
          .onConflictDoNothing()
          .returning({ key: rateLimitBuckets.key });
        if (claimed.length === 0) return 0;
        await notify(
          {
            workspaceId: row.workspace_id,
            event: { kind: "team", type: "interview.update", applicationId: row.application_id },
            actorUserId: null,
            surface: "dashboard",
            dedupeKey: key,
            notificationType: "interview.interviewer_unavailable",
            // Review without names: the stored text never holds one.
            copy: row.masked
              ? { key: "interviewerUnavailableHidden", values: { job: row.job_title } }
              : { key: "interviewerUnavailable", values: { candidateName: row.candidate_name, job: row.job_title } },
            href: `/dashboard/candidates/${row.candidate_id}?tab=interviews`,
            metadata: { interviewId: row.interview_id, applicationId: row.application_id },
          },
          tx,
        );
        return 1;
      });
    } catch (error) {
      log.error({ error, interviewId: row.interview_id }, "unavailable interviewer notice failed");
    }
  }
  return told;
}
