import "server-only";

import { eq } from "drizzle-orm";

import { db, organization, workspaceSettings } from "@harly/db";

import { requirePermission } from "@/features/workspaces/permissions-server";

export async function getCandidateFollowUpSettings() {
  const context = await requirePermission("settings:edit");
  const [row] = await db
    .select({
      consentMonths: workspaceSettings.talentConsentMonths,
      surveyEnabled: workspaceSettings.candidateSurveyEnabled,
      company: organization.name,
    })
    .from(organization)
    .leftJoin(workspaceSettings, eq(workspaceSettings.organizationId, organization.id))
    .where(eq(organization.id, context.organization.id))
    .limit(1);
  return {
    consentMonths: row?.consentMonths ?? null,
    surveyEnabled: row?.surveyEnabled === true,
    company: row?.company ?? "",
  };
}
