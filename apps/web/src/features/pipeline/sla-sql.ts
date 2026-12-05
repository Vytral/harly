import "server-only";

import { sql, type SQL } from "drizzle-orm";

import { applicationStageHistory, applications, jobStages } from "@harly/db";

import { DEFAULT_STAGE_SLA_DAYS } from "./sla";

/** When the application entered its current stage: the last move, else its creation. */
export function stageEnteredAtSql(): SQL<Date> {
  return sql`coalesce((select max(${applicationStageHistory.createdAt}) from ${applicationStageHistory} where ${applicationStageHistory.applicationId} = ${applications.id}), ${applications.createdAt})`;
}

/**
 * Predicate: the application is active and has sat in its stage for at least
 * the stage's SLA. Expects `applications` and `jobStages` (the current stage)
 * to be in the query.
 */
export function overSlaSql(): SQL {
  return sql`(${applications.status} = 'active' and ${stageEnteredAtSql()} <= now() - make_interval(days => coalesce(${jobStages.slaDays}, ${DEFAULT_STAGE_SLA_DAYS})))`;
}
