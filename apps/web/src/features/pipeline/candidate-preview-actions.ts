"use server";

import { eq } from "drizzle-orm";
import { z } from "zod";

import { db, organization, workspaceSettings } from "@harly/db";

import { requireJobPermission } from "@/features/workspaces/permissions-server";

const inputSchema = z.object({ jobId: z.uuid() });

/** What the stage editor's preview of the candidate page needs from the workspace. */
export async function getCandidatePreviewContextAction(input: { jobId: string }) {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { success: false as const };
  const context = await requireJobPermission("jobs:edit", parsed.data.jobId);
  const [row] = await db
    .select({
      company: organization.name,
      workspaceDays: workspaceSettings.candidateResponseDays,
      showStatus: workspaceSettings.portalShowApplicationStatus,
    })
    .from(organization)
    .leftJoin(workspaceSettings, eq(workspaceSettings.organizationId, organization.id))
    .where(eq(organization.id, context.organization.id))
    .limit(1);
  if (!row) return { success: false as const };
  return {
    success: true as const,
    context: { company: row.company, workspaceDays: row.workspaceDays, showStatus: row.showStatus !== false },
  };
}
