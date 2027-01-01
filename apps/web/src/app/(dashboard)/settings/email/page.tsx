import { CandidateEmailsCard } from "@/features/comms/CandidateEmailsCard";
import {
  getCandidateEmailSettings,
  isApplicationStatusHidden,
  listStageEmailOverrides,
} from "@/features/comms/email-rules";
import { getReviewHoldMinutes } from "@/features/review-session/hold";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { EmailSettingsCard } from "@/features/workspaces/EmailSettingsCard";
import { ReplyHandlingSettingsCard } from "@/features/workspaces/ReplyHandlingSettingsCard";
import { MovedAnchors, MovedRow } from "@/features/settings/Moved";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { getTranslations } from "next-intl/server";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import {
  getWorkspaceEmailStatus,
  getWorkspaceInboundEmailStatus,
} from "@/lib/email/config";
import { getMailboxStatus } from "@/lib/mailbox/config";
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
  const [status, inboundStatus, mailboxStatus, t] = await Promise.all([
    getWorkspaceEmailStatus(organization.id),
    getWorkspaceInboundEmailStatus(organization.id),
    getMailboxStatus(organization.id),
    getTranslations("pages.settingsMoved"),
  ]);
  const canEdit = role === "owner" || role === "admin";

  return (
    <div className="space-y-6">
      <MovedAnchors
        moved={{
          "email-log": "/settings/email/log#email-log",
          "email-suppressions": "/settings/email/log#email-suppressions",
          "team-notifications": "/settings/notifications#team-notifications",
        }}
      />
      <EmailSettingsCard status={status} canEdit={canEdit} />
      <CandidateEmailsCard
        initial={candidateEmails}
        overrides={overrides}
        holdMinutes={holdMinutes}
        emailReady={status.enabled || status.usingPlatformDefault}
        statusHidden={statusHidden}
      />
      <ReplyHandlingSettingsCard
        mailboxStatus={mailboxStatus}
        inboundStatus={inboundStatus}
        canEdit={canEdit}
      />
      <MovedRow href="/settings/email/log">{t("deliveryLog")}</MovedRow>
      <MovedRow href="/settings/notifications">{t("notifications")}</MovedRow>
    </div>
  );
}
