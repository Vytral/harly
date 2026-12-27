import { CandidateEmailsCard } from "@/features/comms/CandidateEmailsCard";
import {
  getCandidateEmailSettings,
  isApplicationStatusHidden,
  listStageEmailOverrides,
} from "@/features/comms/email-rules";
import { TeamDefaultsCard } from "@/features/comms/TeamDefaultsCard";
import { getTeamNotificationDefaults } from "@/features/comms/team-defaults";
import { getReviewHoldMinutes } from "@/features/review-session/hold";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { EmailSettingsCard } from "@/features/workspaces/EmailSettingsCard";
import { ReplyHandlingSettingsCard } from "@/features/workspaces/ReplyHandlingSettingsCard";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import {
  getWorkspaceEmailStatus,
  getWorkspaceInboundEmailStatus,
} from "@/lib/email/config";
import { getMailboxStatus } from "@/lib/mailbox/config";
import { DeliveryLog } from "@/features/email-outbox/DeliveryLog";
import { SuppressionList } from "@/features/email-outbox/SuppressionList";
import { listDeliveryLog, listSuppressions } from "@/features/email-outbox/service";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.settingsNav.email");
}

export default async function EmailSettingsPage() {
  await requirePagePermission("settings:edit");
  const { organization, role } = await getWorkspaceContext();
  const searchActor = await resolveSearchActor();
  const [candidateEmails, overrides, statusHidden, holdMinutes] = await Promise.all([
    getCandidateEmailSettings(organization.id),
    listStageEmailOverrides(searchActor),
    isApplicationStatusHidden(organization.id),
    getReviewHoldMinutes(organization.id),
  ]);
  const [status, inboundStatus, mailboxStatus, deliveryLog, suppressions] = await Promise.all([
    getWorkspaceEmailStatus(organization.id),
    getWorkspaceInboundEmailStatus(organization.id),
    getMailboxStatus(organization.id),
    listDeliveryLog({ workspaceId: organization.id, filter: "all", page: 1 }),
    listSuppressions(organization.id),
  ]);
  const teamDefaults = await getTeamNotificationDefaults();
  const canEdit = role === "owner" || role === "admin";

  return (
    <div className="space-y-6">
      <EmailSettingsCard status={status} canEdit={canEdit} />
      <CandidateEmailsCard
        initial={candidateEmails}
        overrides={overrides}
        holdMinutes={holdMinutes}
        emailReady={status.enabled || status.usingPlatformDefault}
        statusHidden={statusHidden}
      />
      <TeamDefaultsCard initial={teamDefaults} />
      <ReplyHandlingSettingsCard
        mailboxStatus={mailboxStatus}
        inboundStatus={inboundStatus}
        canEdit={canEdit}
      />
      <DeliveryLog initial={deliveryLog} />
      <SuppressionList initial={suppressions} />
    </div>
  );
}
