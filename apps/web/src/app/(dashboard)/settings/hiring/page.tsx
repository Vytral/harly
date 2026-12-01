import { BlindFeedbackSettingsCard } from "@/features/workspaces/BlindFeedbackSettingsCard";
import { GravatarSettingsCard } from "@/features/workspaces/GravatarSettingsCard";
import { RejectionReasonsCard } from "@/features/rejection-reasons/RejectionReasonsCard";
import { listRejectionReasons } from "@/features/rejection-reasons/data";
import { getWorkspaceSettingsData } from "@/features/workspaces/data";
import { requirePagePermission } from "@/features/workspaces/permissions-server";

export const dynamic = "force-dynamic";

/** Hiring policies: how feedback is shared, why candidates are rejected, candidate photos. */
export default async function HiringSettingsPage() {
  await requirePagePermission("settings:edit");
  const { context, branding } = await getWorkspaceSettingsData();
  const rejectionReasons = await listRejectionReasons(context.organization.id, {
    includeArchived: true,
  });

  return (
    <div className="space-y-6">
      <BlindFeedbackSettingsCard enabled={branding.blindFeedbackEnabled} />
      <RejectionReasonsCard reasons={rejectionReasons} />
      <GravatarSettingsCard enabled={branding.gravatarEnabled} />
    </div>
  );
}
