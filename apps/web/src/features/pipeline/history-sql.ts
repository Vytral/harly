import "server-only";

import { sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { jobStages, stageIsAnyKindSql } from "@harly/db";

/**
 * True for a stage history row that is a move the application made. Archiving a
 * step that a held rejection still shows the candidate writes a row for it too,
 * so the portal, and undoing the rejection, follow the merge. The application is
 * in its rejected stage all along: a row that leaves an open stage while the
 * last outcome stage it entered has not been left is that bookkeeping, not a
 * move, and must not count for recruiters.
 *
 * `row` is the name `application_stage_history` has in the surrounding query.
 */
export function realStageMoveSql(row: "h" | "application_stage_history"): SQL {
  const h = sql.identifier(row);
  const left = alias(jobStages, "move_from");
  const entered = alias(jobStages, "earlier_to");
  const exited = alias(jobStages, "earlier_from");
  const outcome = ["rejected", "withdrawn"] as const;
  return sql`(
    ${h}."from_stage_id" is null
    or exists (select 1 from "job_stages" "move_from" where ${left.id} = ${h}."from_stage_id" and ${stageIsAnyKindSql(left, outcome)})
    or not coalesce((
      select ${stageIsAnyKindSql(entered, outcome)}
      from "application_stage_history" "earlier"
      join "job_stages" "earlier_to" on ${entered.id} = "earlier"."to_stage_id"
      left join "job_stages" "earlier_from" on ${exited.id} = "earlier"."from_stage_id"
      where "earlier"."application_id" = ${h}."application_id"
        and ("earlier"."created_at", "earlier"."id") < (${h}."created_at", ${h}."id")
        and (${stageIsAnyKindSql(entered, outcome)}
          or ("earlier"."from_stage_id" is not null and ${stageIsAnyKindSql(exited, outcome)}))
      order by "earlier"."created_at" desc, "earlier"."id" desc
      limit 1
    ), false)
  )`;
}
