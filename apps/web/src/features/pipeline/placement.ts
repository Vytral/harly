import "server-only";

import { and, eq, sql } from "drizzle-orm";

import { applications } from "@harly/db";

import { lockApplicationPipelineOrder } from "@/features/applications/pipeline-order";
import type { AppliedTransition } from "@/features/applications/transitions";
import { exactAppliedAt } from "@/features/pipeline/pages";
import type { Placement } from "@/features/pipeline/paging";
import { ConcurrencyConflictError } from "@/lib/concurrent";

type Tx = Parameters<Parameters<typeof import("@harly/db").db.transaction>[0]>[0];

/**
 * Puts a moved card next to a neighbour, inside the transition's transaction.
 * Only the cards after it are renumbered, all by the same amount, so nobody
 * else changes place, whether or not the browser had loaded them.
 */
export async function placeInColumn(
  tx: Tx,
  workspaceId: string,
  moved: AppliedTransition,
  placement: NonNullable<Placement>,
): Promise<void> {
  const stageId = moved.toStageId;
  const movedId = moved.application.id;
  const before = "before" in placement;
  const anchorId = before ? placement.before : placement.after;
  if (anchorId === movedId) return;

  await lockApplicationPipelineOrder(tx, workspaceId, stageId);
  const [anchor] = await tx
    .select({ order: applications.pipelineOrder, applied: exactAppliedAt })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, workspaceId),
        eq(applications.currentStageId, stageId),
        eq(applications.id, anchorId),
      ),
    );
  // Someone moved the neighbour away: the place asked for no longer exists.
  if (!anchor) throw new ConcurrencyConflictError();

  const at = sql`${anchor.applied}::timestamptz`;
  const itself = before ? sql`>=` : sql`>`;
  // Raw, so the cards that only shift keep their `updated_at`.
  await tx.execute(sql`
    update ${applications} set pipeline_order = pipeline_order + 2
    where workspace_id = ${workspaceId} and current_stage_id = ${stageId} and id <> ${movedId}
      and pipeline_order >= ${anchor.order}
      and (pipeline_order > ${anchor.order} or applied_at < ${at} or (applied_at = ${at} and id ${itself} ${anchorId}::uuid))
  `);
  await tx
    .update(applications)
    .set({ pipelineOrder: anchor.order + 1 })
    .where(and(eq(applications.workspaceId, workspaceId), eq(applications.id, movedId)));
}
