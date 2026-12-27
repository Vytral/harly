import { BlindFeedbackSettingsCard } from "@/features/workspaces/BlindFeedbackSettingsCard";
import { GravatarSettingsCard } from "@/features/workspaces/GravatarSettingsCard";
import { ResumePhotoSettingsCard } from "@/features/workspaces/ResumePhotoSettingsCard";
import { RejectionReasonsCard } from "@/features/rejection-reasons/RejectionReasonsCard";
import { listRejectionReasons } from "@/features/rejection-reasons/data";
import { getWorkspaceHiringCompliance } from "@/features/compliance/data";
import { HiringNoticesSettingsCard } from "@/features/compliance/HiringNoticesSettingsCard";
import { SelfIdentificationSettingsCard } from "@/features/compliance/SelfIdentificationSettingsCard";
import { getWorkspaceSettingsData } from "@/features/workspaces/data";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.settingsNav.hiring");
}

/**
 * Hiring policies: how feedback is shared, why candidates are rejected,
 * candidate photos, voluntary self-identification and hiring notices.
 */
export default async function HiringSettingsPage() {
  await requirePagePermission("settings:edit");
  const { context, branding } = await getWorkspaceSettingsData();
  const [rejectionReasons, compliance] = await Promise.all([
    listRejectionReasons(context.organization.id, { includeArchived: true }),
    getWorkspaceHiringCompliance(context.organization.id),
  ]);

  return (
    <div className="space-y-6">
      <BlindFeedbackSettingsCard enabled={branding.blindFeedbackEnabled} />
      <RejectionReasonsCard reasons={rejectionReasons} />
      <GravatarSettingsCard enabled={branding.gravatarEnabled} />
      <ResumePhotoSettingsCard enabled={branding.useResumePhoto} />
      <SelfIdentificationSettingsCard settings={compliance.selfIdentification} />
      <HiringNoticesSettingsCard notices={compliance.notices} companyName={context.organization.name} />
    </div>
  );
}
