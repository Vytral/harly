import { sql, type SQL } from "drizzle-orm";

import { applications, applicationStageHistory } from "@harly/db";

/**
 * Imported people did not apply. They are not "new applicants", and nobody told
 * them when to expect an answer.
 */
export const applicantSql = (): SQL => sql`${applications.source} is distinct from 'csv_import'`;

/** An applicant, or an imported person the team has since moved through the pipeline. */
export const awaitingAnswerSql = (): SQL => sql`(${applicantSql()} or exists (
  select 1 from ${applicationStageHistory}
  where ${applicationStageHistory.applicationId} = ${applications.id} and ${applicationStageHistory.fromStageId} is not null))`;
