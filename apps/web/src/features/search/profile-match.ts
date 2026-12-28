import "server-only";

import { sql, type SQL } from "drizzle-orm";

import { candidateNotes, candidateTags, candidates } from "@harly/db";

import { tokensMatch } from "./match";
import type { NormalizedSearchQuery } from "./query";
import type { WorkspaceSearchActor } from "./scope";

/**
 * What a person can be found by beyond their contact details: tags, notes and
 * the skills, employers and titles kept in `candidates.search_text`. Whoever may
 * open the profile reads all three, so callers only add the workspace, role
 * scope and live-record predicates they already apply to candidates.
 */

/** A trigram index needs three characters; shorter text would read every note. */
const MIN_TOKEN_LENGTH = 3;

export function searchesProfile(query: NormalizedSearchQuery): boolean {
  return query.tokens.some((token) => Array.from(token).length >= MIN_TOKEN_LENGTH);
}

// `search_text` is stored lower-cased and indexed as is, without lower().
function searchTextMatch(column: SQL, query: NormalizedSearchQuery): SQL {
  return sql.join(
    query.tokenContainsPatterns.map((pattern) => sql`${column} like ${pattern}`),
    sql` and `,
  );
}

// Named in full: drizzle drops the table from columns in a select list, where
// `id` would then mean the subquery's own.
const outerId = sql.raw("candidates.id");

/** Which of the three matched, for the row of `candidates` in the outer query. */
export function profileMatchFlags(actor: WorkspaceSearchActor, query: NormalizedSearchQuery) {
  return {
    tag: sql<boolean>`exists (select 1 from ${candidateTags} where ${candidateTags.candidateId} = ${outerId} and ${candidateTags.workspaceId} = ${actor.workspaceId} and ${tokensMatch(candidateTags.label, query)})`,
    note: sql<boolean>`exists (select 1 from ${candidateNotes} where ${candidateNotes.candidateId} = ${outerId} and ${candidateNotes.workspaceId} = ${actor.workspaceId} and ${tokensMatch(candidateNotes.body, query)})`,
    profile: sql<boolean>`coalesce(${searchTextMatch(sql`${candidates.searchText}`, query)}, false)`,
  };
}

/**
 * Candidates matching by any of the three. Uncorrelated, so each branch uses its
 * own trigram index once instead of being probed per person.
 */
export function profileMatchSql(actor: WorkspaceSearchActor, query: NormalizedSearchQuery): SQL {
  return sql`${candidates.id} in (
    select ${candidateTags.candidateId} from ${candidateTags} where ${candidateTags.workspaceId} = ${actor.workspaceId} and ${tokensMatch(candidateTags.label, query)}
    union all
    select ${candidateNotes.candidateId} from ${candidateNotes} where ${candidateNotes.workspaceId} = ${actor.workspaceId} and ${tokensMatch(candidateNotes.body, query)}
    union all
    select s.id from candidates s where s.workspace_id = ${actor.workspaceId} and ${searchTextMatch(sql`s.search_text`, query)}
  )`;
}
