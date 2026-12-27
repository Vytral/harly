import { sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

/** Stored where the column cannot be empty, like the "Redacted Candidate" name. */
export const REDACTED = "Redacted";

/** Not a change to the record: keep the date that lists and metrics read. */
export const keep = (column: AnyPgColumn): SQL => sql`${column}`;

export function stringField(value: unknown, key: string): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "string" && field ? field : null;
}
