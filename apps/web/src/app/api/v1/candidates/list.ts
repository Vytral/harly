import { hasApplicationFilters, type CandidateFilter } from "@/features/filters/candidate-filter";
import type { listCandidatesContract } from "@/server/api/contracts/candidates";
import { requireScope, type ApiKeyContext } from "@/server/api/auth";
import type { z } from "zod";

export type CandidateListQuery = z.infer<typeof listCandidatesContract.parameters.query>;

/**
 * The directory filter a query asks for, or undefined for none. A filter says
 * something about the people it keeps, so it needs the scope that could read it.
 */
export function directoryFilter(
  query: CandidateListQuery,
  /** Every `tag` sent: the published parameter is one string, the filter takes several. */
  tags: string[],
  auth: ApiKeyContext,
): CandidateFilter | undefined {
  const flag = (value: "true" | "false" | undefined) => value === "true" || undefined;
  const byTags = query.tagMode !== undefined;
  const filter: CandidateFilter = {
    q: query.search,
    job: query.job,
    dept: query.dept,
    role: query.role,
    stageKind: query.stageKind,
    stage: query.stage,
    status: query.status,
    owner: query.owner,
    source: query.source,
    tag: byTags && query.tag ? tags.map((tag) => tag.trim()).filter(Boolean).slice(0, 50) : undefined,
    tagMode: query.tagMode,
    skill: query.skill,
    reason: query.reason,
    appliedFrom: query.appliedFrom,
    appliedTo: query.appliedTo,
    stageDaysOver: query.stageDaysOver,
    contactedBefore: query.contactedBefore,
    followUp: query.followUp,
    inPool: flag(query.inPool),
    referred: flag(query.referred),
    mine: flag(query.mine),
    stalled: flag(query.stalled),
    sort: query.sort,
  };
  if (query.tag || byTags) requireScope(auth, "tags:read");
  // The order by oldest application and the text search read applications too.
  if (hasApplicationFilters(filter) || filter.reason || filter.q || filter.sort === "oldest") {
    requireScope(auth, "applications:read");
  }
  // "Stalled" leaves out who has a follow-up ahead.
  if (filter.followUp || filter.stalled) requireScope(auth, "tasks:read");
  if (filter.inPool) requireScope(auth, "pool:read");
  if (filter.q) {
    requireScope(auth, "notes:read");
    requireScope(auth, "tags:read");
  }
  const asked = Object.entries(filter).some(([, value]) => value !== undefined);
  return asked ? filter : undefined;
}
