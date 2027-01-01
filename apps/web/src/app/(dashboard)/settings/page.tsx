import { redirect } from "next/navigation";

import { CompanyBrandingSection } from "@/features/workspaces/CompanyBrandingSection";
import { getWorkspaceSettingsData } from "@/features/workspaces/data";
import { can, requirePagePermission } from "@/features/workspaces/permissions-server";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.settingsNav.company");
}

export default async function SettingsPage() {
  // DSAR reviewers and interview managers can enter Settings from the app
  // sidebar, but should land on the one surface that is theirs.
  if (!(await can("settings:edit"))) {
    if (await can("dsar:manage")) redirect("/settings/legal");
    if (await can("interviews:manage")) redirect("/settings/hiring");
  }
  await requirePagePermission("settings:edit");
  const { context, branding } = await getWorkspaceSettingsData();

  // Hiring policies (blind feedback, rejection reasons, candidate photos)
  // live in Settings → Hiring.
  return <CompanyBrandingSection workspace={branding} currentRole={context.role} />;
}
