import "server-only";

import { shownSourceSql } from "@/features/applications/imported";
import { and, isNull, sql, type SQL } from "drizzle-orm";

import { applications, candidates } from "@harly/db";

import type { CandidateFilter } from "@/features/filters/candidate-filter";
import { applicationWhere, candidateFilterSql } from "@/features/filters/candidate-sql";
import { lowerLike } from "@/features/search/match";
import { normalizeSearchQuery } from "@/features/search/query";
import type { WorkspaceSearchActor } from "@/features/search/scope";

/** Every word of the query appears in the name, the email or the application's source. */
function searchSql(raw: string): SQL | undefined {
  const query = normalizeSearchQuery(raw, { minLength: 1 });
  if (!query) return undefined;
  const text = sql`concat_ws(' ', ${candidates.firstName}, ${candidates.lastName}, ${candidates.email}, ${shownSourceSql()})`;
  return and(
    isNull(candidates.anonymizedAt),
    ...query.tokenContainsPatterns.map((pattern) => lowerLike(text, pattern)),
  );
}

/**
 * The applications of a pipeline that pass its filters, inside the actor's
 * workspace and job scope. The board, the list, their counts, the profile's
 * previous / next and "Review this stage" all use it. Expects `applications`,
 * `candidates`, `jobs` (live) and `jobStages` (the current stage) joined, and
 * the caller to name the job.
 */
export function pipelineWhere(actor: WorkspaceSearchActor, filter: CandidateFilter): SQL {
  const { q, tag, tagMode, skill, inPool, referred, contactedBefore, ...application } = filter;
  // Filters about the person rather than the application.
  const person = { tag, tagMode, skill, inPool, referred, contactedBefore };
  return and(
    applicationWhere(actor, application),
    isNull(candidates.deletedAt),
    q ? searchSql(q) : undefined,
    ...(tag?.length || skill?.length || inPool || referred || contactedBefore
      ? candidateFilterSql(actor, person)
      : []),
    // A rejection reason is about the person's history, like the directory treats it.
    filter.reason?.length ? isNull(candidates.anonymizedAt) : undefined,
  )!;
}
