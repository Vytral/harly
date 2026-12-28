import type { TableTreatments } from "./contract";
import { CANDIDATE_LIFECYCLE } from "./registry";

/**
 * Columns that make a table candidate data: a candidate or application id, the
 * id of a record that is theirs, a polymorphic reference, or an address.
 */
const CANDIDATE_COLUMN =
  /(^|_)(candidate|application)(_[ab])?_id$|^(interview|offer|document|thread|envelope)_id$|^client_user_id$|(^|_)e?mails?$|(^|_)email_hash$|^recipients$|^(target|entity|resource|record|owner|aggregate|subject|waiting_resource)_type$/;

export const declaredTables = () =>
  new Map<string, TableTreatments>(CANDIDATE_LIFECYCLE.flatMap((domain) => Object.entries(domain.tables)));

export function undeclared(columns: ReadonlyArray<{ table: string; column: string }>): string[] {
  const declared = declaredTables();
  return columns
    .filter(({ table, column }) => CANDIDATE_COLUMN.test(column) && !declared.has(table))
    .map(({ table, column }) => `${table}.${column}`);
}
