import "server-only";

import type { SQL } from "drizzle-orm";

import type { WorkspaceSearchActor } from "@/features/search/scope";

/**
 * A filter field the engine does not know itself. Its values arrive in
 * `CandidateFilter.custom[key]`, read by `parseCandidateFilter` when the key is
 * passed to it.
 */
export type CandidateFilterField = {
  key: string;
  /**
   * `application`: the predicate is evaluated on one application row together
   * with the other application filters. `candidate`: on the candidate row.
   */
  on: "application" | "candidate";
  /** Reads personal attributes, so anonymized people never match it. */
  personal?: boolean;
  /** Undefined adds nothing. Must itself restrict what the actor may see. */
  where(values: readonly string[], actor: WorkspaceSearchActor): SQL | undefined;
};

export const candidateFilterFields: readonly CandidateFilterField[] = [];
