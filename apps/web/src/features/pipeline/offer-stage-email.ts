import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import { db, effectiveStageKind, jobStages, offers } from "@harly/db";

/**
 * Whether a move nobody made an email choice for (REST, MCP, automations) must
 * stay quiet: `false` for a move into an offer-kind stage while any of the
 * moved applications has no sent offer. The stage update would tell the
 * candidate they reached the offer before the team has made one; the offer
 * email itself is the announcement. `undefined` leaves the stage setting in
 * charge. A caller with an explicit choice must not ask.
 */
export async function automaticMoveNotification(input: {
  workspaceId: string;
  toStageId: string;
  applicationIds: readonly string[];
  database?: typeof db;
}): Promise<false | undefined> {
  const database = input.database ?? db;
  const [stage] = await database
    .select({ name: jobStages.name, kind: jobStages.kind })
    .from(jobStages)
    .where(and(eq(jobStages.workspaceId, input.workspaceId), eq(jobStages.id, input.toStageId)))
    .limit(1);
  if (!stage || effectiveStageKind(stage) !== "offer") return undefined;

  const applicationIds = [...new Set(input.applicationIds)];
  const extended = await database
    .selectDistinct({ applicationId: offers.applicationId })
    .from(offers)
    .where(
      and(
        eq(offers.workspaceId, input.workspaceId),
        inArray(offers.applicationId, applicationIds),
        inArray(offers.status, ["sent", "accepted"]),
      ),
    );
  return extended.length === applicationIds.length ? undefined : false;
}
