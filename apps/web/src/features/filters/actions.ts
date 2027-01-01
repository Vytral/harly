"use server";

import { z } from "zod";

import { listCandidateDirectoryPage } from "@/features/candidates/data";
import { toCandidateRows } from "@/features/candidates/directory-rows";
import { parseCandidateFilter } from "@/features/filters/candidate-filter";
import { FACET_KEYS, type FacetKey } from "@/features/filters/facet-keys";
import { listCandidateFacet } from "@/features/filters/facets";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requirePermission } from "@/features/workspaces/permissions-server";

const pageSchema = z.object({
  search: z.string().max(4000),
  cursor: z.string().max(2000).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

/** The next rows of the directory for the filter in `search`. */
export async function loadCandidateRowsAction(input: z.input<typeof pageSchema>) {
  const { search, cursor, limit } = pageSchema.parse(input);
  const context = await requirePermission("candidates:view");
  const page = await listCandidateDirectoryPage({
    filter: parseCandidateFilter(new URLSearchParams(search)),
    cursor,
    limit,
  });
  const [rows, moved] = await Promise.all([
    toCandidateRows(page.rows, context.organization.id),
    toCandidateRows(page.moved, context.organization.id),
  ]);
  return { rows, moved, nextCursor: page.nextCursor, total: page.total };
}

/** The options of one filter, loaded when its pill opens. */
export async function loadCandidateFacetAction(key: FacetKey) {
  const facet = z.enum(FACET_KEYS).parse(key);
  await requirePermission("candidates:view");
  return listCandidateFacet(await resolveSearchActor(), facet);
}
