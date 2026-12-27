"use server";

import { z } from "zod";

import { pipelineFilter } from "@/features/pipeline/filter";
import { loadPipelinePage } from "@/features/pipeline/pages";
import { listRankedApplications } from "@/features/pipeline/ranking";
import { ALL_STAGES, PIPELINE_PAGE_SIZE } from "@/features/pipeline/paging";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requirePermission } from "@/features/workspaces/permissions-server";

/** The most cards one window holds: what a recruiter has loaded is read again after a change. */
const MAX_WINDOW = 10_000;

const pageSchema = z.object({
  jobId: z.uuid(),
  search: z.string().max(4000),
  windows: z
    .array(
      z.object({
        key: z.union([z.uuid(), z.literal(ALL_STAGES)]),
        limit: z.number().int().min(1).max(MAX_WINDOW),
        cursor: z.string().max(500).nullish(),
      }),
    )
    .max(100),
});

/** More cards, or the loaded ones again, with the counts as they are now. */
export async function loadPipelinePageAction(input: z.input<typeof pageSchema>) {
  const { jobId, search, windows } = pageSchema.parse(input);
  await requirePermission("candidates:view");
  return loadPipelinePage(
    await resolveSearchActor(),
    jobId,
    pipelineFilter(new URLSearchParams(search)),
    windows,
  );
}

const rankingSchema = z.object({ jobId: z.uuid(), offset: z.number().int().min(0) });

export async function loadRankingAction(input: z.input<typeof rankingSchema>) {
  const { jobId, offset } = rankingSchema.parse(input);
  await requirePermission("candidates:view");
  return listRankedApplications(await resolveSearchActor(), jobId, {
    offset,
    limit: PIPELINE_PAGE_SIZE,
  });
}
