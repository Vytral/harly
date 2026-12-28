import "server-only";

import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import { applications, db } from "@harly/db";

import { requireApplicationPermission } from "@/features/workspaces/permissions-server";

import { loadComparison } from "./data";
import { recordDecision, type DecisionResult } from "./decisions";

/**
 * A decision written down while rejecting or making an offer. Nobody compared
 * anybody, so what was "seen" is this person's record as it stands now, under
 * the same rules as from Compare: nothing hidden by blind feedback is decided on.
 */
export async function recordDecisionAlongside(input: {
  applicationId: string;
  outcome: "do_not_proceed" | "hire";
  rationale: string;
  rejectionReasonCode?: string | null;
}): Promise<DecisionResult> {
  const context = await requireApplicationPermission("candidates:move", input.applicationId);
  const [application] = await db
    .select({ jobId: applications.jobId })
    .from(applications)
    .where(and(eq(applications.workspaceId, context.organization.id), eq(applications.id, input.applicationId)));
  if (!application) return { ok: false, reason: "not_found" };
  const seen = (await loadComparison(application.jobId, [input.applicationId])).people.find(
    (person) => person.applicationId === input.applicationId,
  );
  return recordDecision({
    ...input,
    id: randomUUID(),
    jobId: application.jobId,
    comparedIds: [input.applicationId],
    digest: seen?.digest ?? "",
  });
}
