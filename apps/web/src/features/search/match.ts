import { and, sql, type AnyColumn, type SQL } from "drizzle-orm";

import { candidates } from "@harly/db";

import type { NormalizedSearchQuery } from "./query";

/**
 * SQL building blocks for text search, shared by the global search, the
 * candidates directory and the previous / next queries so a person is found
 * the same way everywhere. Text is compared through lower(...) so the trigram
 * indexes from migration 0155 apply to the same expressions.
 */

export const candidateFullName = sql`(${candidates.firstName} || ' ' || ${candidates.lastName})`;

export function lowerLike(expression: SQL | AnyColumn, pattern: string): SQL {
  return sql`lower(${expression}) like ${pattern}`;
}

/** Every query token appears in the text (order-independent). */
export function tokensMatch(
  expression: SQL | AnyColumn,
  query: NormalizedSearchQuery,
): SQL {
  return and(
    ...query.tokenContainsPatterns.map((pattern) => lowerLike(expression, pattern)),
  )!;
}
