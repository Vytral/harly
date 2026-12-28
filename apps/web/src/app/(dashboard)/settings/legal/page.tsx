import { redirect } from "next/navigation";

import { HoldsAwaitingRetentionCard } from "@/features/documents/HoldsAwaitingRetentionCard";
import {
  listHoldsAwaitingRetention,
  listHoldsOfRemovedDocuments,
} from "@/features/documents/legal-hold-awaiting";
import { RemovedDocumentHoldsCard } from "@/features/documents/RemovedDocumentHoldsCard";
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

  const [settings, requests, holds, removedHolds] = await Promise.all([
    canEditSettings ? getLegalSettingsData() : null,
    canManageDsar ? getDsarRequests() : [],
    listHoldsAwaitingRetention(),
    listHoldsOfRemovedDocuments(),
  ]);

  return (
    <div className="space-y-6">
      {settings ? <LegalSettings settings={settings} /> : null}
      <HoldsAwaitingRetentionCard holds={holds} />
      <RemovedDocumentHoldsCard holds={removedHolds} />
      {canManageDsar ? <DsarRequestsSection requests={requests} /> : null}
    </div>
  );
}
