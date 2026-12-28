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

/**
 * The source as people read it. `applications.source` stays `csv_import` for
 * every import, which is what keeps them out of "new applicants"; the system
 * the person came from is the run's own reference, so past imports say it too.
 * `table` is the name `applications` goes by in the query.
 */
export function shownSourceSql(table = "applications"): SQL<string | null> {
  const column = (name: string) => sql.raw(`"${table}"."${name}"`);
  return sql<string | null>`case when ${column("source")} = 'csv_import' then coalesce((
    select er.source || '_import' from external_refs er
    where er.workspace_id = ${column("workspace_id")} and er.record_type = 'application'
      and er.record_id = ${column("id")} and er.source <> 'csv' limit 1
  ), 'csv_import') else ${column("source")} end`;
}

const SYSTEM_NAMES: Record<string, string> = {
  ashby_import: "Ashby",
  greenhouse_import: "Greenhouse",
  join_import: "JOIN",
  lever_import: "Lever",
  workable_import: "Workable",
};

/** The system a shown source names, or null for anything else (a CSV file too). */
export const importSystemName = (source: string | null | undefined): string | null =>
  (source && SYSTEM_NAMES[source]) || null;
