import { redirect } from "next/navigation";

import { getWorkspaceHiringCompliance } from "@/features/compliance/data";
import { HiringNoticesSettingsCard } from "@/features/compliance/HiringNoticesSettingsCard";
import { SelfIdentificationSettingsCard } from "@/features/compliance/SelfIdentificationSettingsCard";
import { getWorkspaceContext } from "@/features/workspaces/context";

import { HoldsAwaitingRetentionCard } from "@/features/documents/HoldsAwaitingRetentionCard";
import {
  listHoldsAwaitingRetention,
  listHoldsOfRemovedDocuments,
} from "@/features/documents/legal-hold-awaiting";
import { RemovedDocumentHoldsCard } from "@/features/documents/RemovedDocumentHoldsCard";
import { CandidateFollowUpCard } from "@/features/talent-consent/CandidateFollowUpCard";
import { getCandidateFollowUpSettings } from "@/features/talent-consent/settings-data";
import { LegalSettings } from "@/features/workspaces/LegalSettingsCard";
import { DsarRequestsSection } from "@/features/workspaces/DsarRequestsSection";
import { getDsarRequests } from "@/features/workspaces/dsar-actions";
import { getLegalSettingsData } from "@/features/workspaces/legal-settings-actions";
import { can, requireAnyPagePermission } from "@/features/workspaces/permissions-server";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.settingsNav.legal");
}

export default async function LegalSettingsPage() {
  await requireAnyPagePermission(["settings:edit", "dsar:manage"]);
  const [canEditSettings, canManageDsar] = await Promise.all([
    can("settings:edit"),
    can("dsar:manage"),
  ]);
  if (!canEditSettings && !canManageDsar) redirect("/dashboard");

  const { organization } = await getWorkspaceContext();
  const [settings, requests, holds, removedHolds, followUp, compliance] = await Promise.all([
    canEditSettings ? getLegalSettingsData() : null,
    canManageDsar ? getDsarRequests() : [],
    listHoldsAwaitingRetention(),
    listHoldsOfRemovedDocuments(),
    canEditSettings ? getCandidateFollowUpSettings() : null,
    canEditSettings ? getWorkspaceHiringCompliance(organization.id) : null,
  ]);

  return (
    <div className="space-y-6">
      {settings ? <LegalSettings settings={settings} /> : null}
      {followUp ? <CandidateFollowUpCard {...followUp} /> : null}
      {compliance ? (
        <>
          <SelfIdentificationSettingsCard settings={compliance.selfIdentification} />
          <HiringNoticesSettingsCard notices={compliance.notices} companyName={organization.name} />
        </>
      ) : null}
      <HoldsAwaitingRetentionCard holds={holds} />
      <RemovedDocumentHoldsCard holds={removedHolds} />
      {canManageDsar ? <DsarRequestsSection requests={requests} /> : null}
    </div>
  );
}
